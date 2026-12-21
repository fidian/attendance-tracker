import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '../services/config.service';
import { diOverride } from '../di';
import { EventScreenComponent } from './event-screen.controller';
import { FirebaseService } from '../services/firebase.service';
import { NavigationService } from '../services/navigation.service';
import { OnlineService } from '../services/online.service';
import { EventService } from '../services/event.service';
import { RosterService, type Person } from '../services/roster.service';
import { storage } from '../services/local-storage.service';

/**
 * What the screen's actions send to the database. A recorder stands in for
 * `FirebaseService`, the one service that reaches out (see AGENTS.md); every
 * other service is the real one.
 */
class RecordingFirebase {
    calls: { op: string; path: string; value: unknown }[] = [];
    /** Set to make the next write fail the way the rules refuse one. */
    refuse = false;
    private _release: (() => void) | null = null;
    /** Set to hold writes until `release()`, to see the in-flight state. */
    hold = false;

    private _record(op: string, path: string, value: unknown) {
        this.calls.push({ op, path, value });

        if (this.refuse) {
            return Promise.reject(new Error('PERMISSION_DENIED: Permission denied'));
        }

        if (this.hold) {
            return new Promise<void>(resolve => {
                this._release = resolve;
            });
        }

        return Promise.resolve();
    }

    release() {
        this._release?.();
    }

    write(path: string, value: unknown) {
        return this._record('write', path, value);
    }

    writeMany(path: string, value: unknown) {
        return this._record('writeMany', path, value);
    }

    async append(path: string, value: unknown) {
        await this._record('append', path, value);

        return 'new-id';
    }
}

const CONNECTION = {
    databaseUrl: 'https://attendance-sample-default-rtdb.firebaseio.com',
    groupId: 'M5wzfssFBd3AYKAEVCdqiX',
};
const ROSTER = `groups/${CONNECTION.groupId}/roster`;

const ada: Person = { id: 'p1', display: 'Ada', extra: {}, present: false };

describe('the event screen', () => {
    let firebase: RecordingFirebase;
    let screen: EventScreenComponent;

    beforeEach(() => {
        storage.clear();
        const config = new ConfigService();
        config.set(CONNECTION);
        diOverride(ConfigService, config);
        firebase = new RecordingFirebase();
        diOverride(FirebaseService, firebase as unknown as FirebaseService);
        // Fresh real services, built over this test's recorder: the injector
        // keeps instances, and one from an earlier test holds its recorder.
        diOverride(EventService, new EventService());
        diOverride(RosterService, new RosterService());
        diOverride(NavigationService, new NavigationService());
        diOverride(OnlineService, new OnlineService());
        vi.stubGlobal('history', { pushState: vi.fn(), replaceState: vi.fn() });
        vi.stubGlobal('location', { pathname: '/attendance-tracker/' });
        screen = new EventScreenComponent();
        screen.eventId = 'e1';
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        screen.onDestroy();
    });

    describe('a tap', () => {
        it('writes the opposite of what the screen shows, and only that', async () => {
            await screen.toggle(ada);
            await screen.toggle({ ...ada, present: true });

            expect(firebase.calls).toEqual([
                { op: 'write', path: `${ROSTER}/e1/p1/present`, value: true },
                { op: 'write', path: `${ROSTER}/e1/p1/present`, value: false },
            ]);
        });

        it('leaves present alone: only the listener sets it', async () => {
            await screen.toggle(ada);

            expect(ada.present).toBe(false);
        });

        it('shows the write in flight, and ignores a second tap meanwhile', async () => {
            firebase.hold = true;
            const first = screen.toggle(ada);

            expect(screen.isPending('p1', screen.pending)).toBe(true);
            await screen.toggle(ada);
            expect(firebase.calls).toHaveLength(1);

            firebase.release();
            await first;
            expect(screen.isPending('p1', screen.pending)).toBe(false);
        });

        it('records nothing while offline', async () => {
            screen.online = false;
            await screen.toggle(ada);

            expect(firebase.calls).toEqual([]);
        });

        it('says who was not saved when the database refuses', async () => {
            firebase.refuse = true;
            await screen.toggle(ada);

            expect(screen.toast).toContain('Ada was not saved.');
            expect(screen.toast).toContain('security rules');
            expect(screen.pending).toEqual({});
        });
    });

    describe('importing a sheet', () => {
        const file = (name: string, text: string) =>
            ({ name, text: async () => text }) as unknown as File;

        it('stores the columns and replaces the roster', async () => {
            await screen.importFile(
                file('roster.csv', 'Display,Phone #\r\nAda,555\r\nZoe,556')
            );

            expect(screen.error).toBe('');
            expect(firebase.calls.map(call => call.op)).toEqual([
                'write',
                'write',
            ]);
            const [columns, roster] = firebase.calls;
            expect(columns.path).toBe(
                `groups/${CONNECTION.groupId}/events/e1/columns`
            );
            expect(roster.path).toBe(`${ROSTER}/e1`);
            expect(Object.keys(roster.value as object)).toHaveLength(2);
            expect(screen.toast).toContain('Imported 2 people.');
            expect(screen.toast).toContain('Phone #');
        });

        it('refuses a sheet with nobody in it, and writes nothing', async () => {
            await screen.importFile(file('roster.csv', 'Display,Dept\r\n'));

            expect(screen.error).toMatch(/No rows/);
            expect(firebase.calls).toEqual([]);
        });
    });

    describe('copying', () => {
        it('copies the people without their attendance', async () => {
            screen.event = { id: 'e1', name: 'Meeting', columns: ['Dept'], createdAt: 1 };
            screen.people = [{ ...ada, present: true, extra: { Dept: 'Law' } }];
            await screen.copyEvent();

            const event = firebase.calls.find(call => call.op === 'append');
            expect(event?.value).toMatchObject({ name: 'Meeting (copy)', columns: ['Dept'] });
            const roster = firebase.calls.find(call =>
                call.path.endsWith('/roster/new-id')
            );
            expect(Object.values(roster?.value as object)).toEqual([
                { display: 'Ada', extra: { Dept: 'Law' }, present: false },
            ]);
        });
    });

    describe('deleting', () => {
        it('removes the event and its roster in one write', async () => {
            await screen.deleteEvent();

            expect(firebase.calls).toEqual([
                {
                    op: 'writeMany',
                    path: `groups/${CONNECTION.groupId}`,
                    value: { 'events/e1': null, 'roster/e1': null },
                },
            ]);
        });

        it('stays on the screen and says why when it fails', async () => {
            firebase.refuse = true;
            screen.view = 'confirm-delete';
            await screen.deleteEvent();

            expect(screen.error).toContain('security rules');
            expect(screen.view).toBe('list');
        });
    });
});
