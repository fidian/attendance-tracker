import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupService } from '../services/backup.service';
import { ConfigService } from '../services/config.service';
import { diOverride } from '../di';
import { EventListScreenComponent } from './event-list-screen.controller';
import { EventService } from '../services/event.service';
import { FirebaseService } from '../services/firebase.service';
import { NavigationService } from '../services/navigation.service';
import { RosterService } from '../services/roster.service';
import { SEED_PEOPLE } from '../services/seed';
import { storage } from '../services/local-storage.service';

/**
 * The event list's actions, over a recorder standing in for
 * `FirebaseService` (see AGENTS.md). Every other service is real.
 */
class RecordingFirebase {
    calls: { op: string; path: string; value: unknown }[] = [];
    data: Record<string, unknown> = {};

    write(path: string, value: unknown) {
        this.calls.push({ op: 'write', path, value });

        return Promise.resolve();
    }

    writeMany(path: string, value: unknown) {
        this.calls.push({ op: 'writeMany', path, value });

        return Promise.resolve();
    }

    async append(path: string, value: unknown) {
        this.calls.push({ op: 'append', path, value });

        return 'new-id';
    }

    async read(path: string) {
        return this.data[path] ?? null;
    }
}

const CONNECTION = {
    databaseUrl: 'https://attendance-sample-default-rtdb.firebaseio.com',
    groupId: 'M5wzfssFBd3AYKAEVCdqiX',
};
const GROUP = `groups/${CONNECTION.groupId}`;

describe('the event list', () => {
    let firebase: RecordingFirebase;
    let screen: EventListScreenComponent;

    beforeEach(() => {
        storage.clear();
        const config = new ConfigService();
        config.set(CONNECTION);
        diOverride(ConfigService, config);
        firebase = new RecordingFirebase();
        diOverride(FirebaseService, firebase as unknown as FirebaseService);
        diOverride(EventService, new EventService());
        diOverride(RosterService, new RosterService());
        diOverride(BackupService, new BackupService());
        diOverride(NavigationService, new NavigationService());
        vi.stubGlobal('history', { pushState: vi.fn(), replaceState: vi.fn() });
        vi.stubGlobal('location', { pathname: '/attendance-tracker/' });
        screen = new EventListScreenComponent();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        screen.onDestroy();
    });

    it('creates an empty event, after the marker that keeps the group alive', async () => {
        screen.startNew();
        screen.setNewName('Meeting');
        await screen.createEvent();

        expect(screen.error).toBe('');
        expect(firebase.calls.map(call => [call.op, call.path])).toEqual([
            ['write', `${GROUP}/meta/createdAt`],
            ['append', `${GROUP}/events`],
        ]);
    });

    it('copies the chosen event: its columns and people, not their attendance', async () => {
        firebase.data[`${GROUP}/events/e1`] = {
            name: 'Last week',
            columns: ['Dept'],
            createdAt: 1,
        };
        firebase.data[`${GROUP}/roster/e1`] = {
            p1: { display: 'Ada', extra: { Dept: 'Law' }, present: true },
        };
        screen.startNew(true);
        screen.setNewSource('e1');
        screen.setNewName('This week');
        await screen.createEvent();

        const event = firebase.calls.find(call => call.op === 'append');
        expect(event?.value).toMatchObject({ name: 'This week', columns: ['Dept'] });
        const roster = firebase.calls.find(
            call => call.path === `${GROUP}/roster/new-id`
        );
        expect(Object.values(roster?.value as object)).toEqual([
            { display: 'Ada', extra: { Dept: 'Law' }, present: false },
        ]);
    });

    it('says what is wrong with a name the database would refuse', async () => {
        screen.startNew();
        screen.setNewName('x'.repeat(500));
        await screen.createEvent();

        expect(screen.error).toMatch(/at most/);
        expect(firebase.calls).toEqual([]);
    });

    it('fills a brand-new database with the sample roster', async () => {
        await screen.seed();

        const roster = firebase.calls.find(
            call => call.path === `${GROUP}/roster/new-id`
        );
        expect(Object.keys(roster?.value as object)).toHaveLength(
            SEED_PEOPLE.length
        );
    });

    describe('restoring', () => {
        const file = (value: unknown) =>
            ({ text: async () => JSON.stringify(value) }) as unknown as File;
        const BACKUP = {
            version: 1,
            events: { e1: { name: 'Meeting', createdAt: 1 } },
            roster: { e1: { p1: { display: 'Ada', present: true } } },
        };

        it('asks first, and does nothing when told no', async () => {
            vi.stubGlobal('confirm', () => false);
            await screen.restore(file(BACKUP));

            expect(firebase.calls).toEqual([]);
        });

        it('writes the marker, then everything in one write', async () => {
            vi.stubGlobal('confirm', () => true);
            await screen.restore(file(BACKUP));

            expect(screen.error).toBe('');
            expect(firebase.calls.map(call => [call.op, call.path])).toEqual([
                ['write', `${GROUP}/meta/createdAt`],
                ['writeMany', GROUP],
            ]);
            expect(screen.toast).toBe('Restored 1 event.');
        });

        it('refuses a file that is not a backup', async () => {
            vi.stubGlobal('confirm', () => true);
            await screen.restore(file({ hello: 'world' }));

            expect(screen.error).toMatch(/not a backup/);
            expect(firebase.calls).toEqual([]);
        });
    });
});
