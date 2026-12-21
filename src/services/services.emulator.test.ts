import { readFileSync } from 'node:fs';
import {
    initializeTestEnvironment,
    type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BackupService } from './backup.service';
import { ConfigService } from './config.service';
import { diOverride } from '../di';
import { EventService } from './event.service';
import { FirebaseService } from './firebase.service';
import { RosterService, type Person } from './roster.service';
import { rowsToPeople } from './sheet.service';
import { storage } from './local-storage.service';

/**
 * The services, through the real `FirebaseService` and the real SDK, against
 * the Realtime Database emulator with `database.rules.json` loaded. The unit
 * tests fake the database; these are what show the app's own writes are
 * ones the rules accept, which a rules change can quietly break.
 *
 * Run by `npm run test:emulator`. Every id here is invented.
 */
const PROJECT = 'demo-attendance';
const CONNECTION = {
    // Only used to build paths; the SDK is pointed at the emulator below.
    databaseUrl: 'https://attendance-sample-default-rtdb.firebaseio.com',
    groupId: 'TESTgroupCCCCCCCCCCCCCC',
};

let env: RulesTestEnvironment;
let firebase: FirebaseService;
let events: EventService;
let roster: RosterService;
let backup: BackupService;

const GROUP = `groups/${CONNECTION.groupId}`;

/** Resolves once `test` passes for the latest roster the watch reported. */
const until = (
    eventId: string,
    test: (people: Person[]) => boolean
): Promise<Person[]> =>
    new Promise(resolve => {
        const stop = roster.watch(eventId, people => {
            if (test(people)) {
                setTimeout(stop);
                resolve(people);
            }
        });
    });

beforeAll(async () => {
    env = await initializeTestEnvironment({
        projectId: PROJECT,
        database: {
            rules: readFileSync(
                new URL('../../firebase/database.rules.json', import.meta.url),
                'utf8'
            ),
        },
    });
    const host = process.env.FIREBASE_DATABASE_EMULATOR_HOST || '127.0.0.1:9000';
    firebase = new FirebaseService();
    firebase.connect(`http://${host}?ns=${PROJECT}`);
});

afterAll(async () => {
    firebase?.disconnect();
    await env?.cleanup();
});

beforeEach(async () => {
    await env.clearDatabase();
    storage.clear();
    const config = new ConfigService();
    config.set(CONNECTION);
    diOverride(ConfigService, config);
    diOverride(FirebaseService, firebase);
    events = new EventService();
    roster = new RosterService();
    backup = new BackupService();
});

describe('events', () => {
    it('creates, lists, renames and deletes an event with its roster', async () => {
        const id = await events.create('Meeting', ['Dept']);
        await roster.add(id, { display: 'Ada', extra: { Dept: 'Law' }, present: false });

        expect((await events.list()).map(event => event.name)).toEqual(['Meeting']);

        await events.rename(id, 'Renamed');
        expect((await events.find(id))?.name).toBe('Renamed');

        await events.remove(id);
        expect(await events.list()).toEqual([]);
        expect(await roster.list(id)).toEqual([]);
        // The group survives its last event, because of the meta record.
        expect(await firebase.read(`${GROUP}/meta/createdAt`)).toEqual(
            expect.any(Number)
        );
    });

    it('refuses to rename an event another phone deleted', async () => {
        const id = await events.create('Meeting');
        await events.remove(id);

        await expect(events.rename(id, 'Back')).rejects.toThrow(/permission/i);
        expect(await events.find(id)).toBeNull();
    });
});

describe('the roster', () => {
    let eventId: string;

    beforeEach(async () => {
        eventId = await events.create('Meeting', ['Dept']);
    });

    /** The original bug, now against the real SDK rather than a recorder. */
    it('reports an empty roster instead of waiting forever', async () => {
        expect(await until(eventId, () => true)).toEqual([]);
    });

    it('marks somebody present, and the watch sees it', async () => {
        const id = await roster.add(eventId, {
            display: 'Ada',
            extra: {},
            present: false,
        });
        await roster.setPresent(eventId, id, true);

        const people = await until(eventId, list => list.length === 1);
        expect(people[0].present).toBe(true);
    });

    it('edits a person without touching whether they are here', async () => {
        const id = await roster.add(eventId, {
            display: 'Ada',
            extra: {},
            present: false,
        });
        await roster.setPresent(eventId, id, true);
        await roster.update(eventId, id, { display: 'Ada L.', extra: { Dept: 'Law' } });

        expect(await roster.list(eventId)).toEqual([
            { id, display: 'Ada L.', extra: { Dept: 'Law' }, present: true },
        ]);
    });

    /**
     * Used to succeed, leaving `{ present: true }` behind: a person the app
     * cannot show, carried in every backup from then on.
     */
    it('refuses a tap on somebody another phone deleted', async () => {
        const id = await roster.add(eventId, {
            display: 'Ada',
            extra: {},
            present: false,
        });
        await roster.removeMany(eventId, [id]);

        await expect(roster.setPresent(eventId, id, true)).rejects.toThrow(
            /permission/i
        );
        expect(await firebase.read(`${GROUP}/roster/${eventId}`)).toBeNull();
    });

    /**
     * The bug: a `Phone #` heading became a key the database refuses, and
     * the SDK threw on the whole import.
     */
    it('imports a sheet whose headings the database cannot hold as keys', async () => {
        // The SDK throws before anything is sent, not even a rejection.
        expect(() =>
            firebase.write(`${GROUP}/roster/${eventId}/p1`, {
                display: 'Ada',
                extra: { 'Phone #': '555' },
            })
        ).toThrow(/invalid key/i);

        const sheet = rowsToPeople([
            ['Display', 'Phone #', 'Dept/Unit', 'Notes.'],
            ['Ada', '555', 'Law', 'n'.repeat(600)],
        ]);
        await events.setColumns(eventId, sheet.columns);
        await roster.replaceAll(eventId, sheet.people);

        const [ada] = await roster.list(eventId);
        expect(Object.keys(ada.extra).sort()).toEqual([...sheet.columns].sort());
        expect((await events.find(eventId))?.columns).toEqual(sheet.columns);
    });

    it('copies a roster into a new event without the attendance', async () => {
        await roster.replaceAll(eventId, [
            { display: 'Ada', extra: {}, present: true },
        ]);
        const copy = await events.create('Copy');
        await roster.replaceAll(copy, (await roster.list(eventId)).map(p => ({
            ...p,
            present: false,
        })));

        expect((await roster.list(copy)).map(p => p.present)).toEqual([false]);
    });
});

describe('backup and restore', () => {
    it('round trips the whole group', async () => {
        const id = await events.create('Meeting', ['Dept']);
        await roster.add(id, { display: 'Ada', extra: { Dept: 'Law' }, present: true });
        const file = JSON.parse(JSON.stringify(await backup.create()));

        await events.remove(id);
        await events.create('Different');

        expect(await backup.restore(file)).toBe(1);
        expect((await events.list()).map(event => event.name)).toEqual(['Meeting']);
        expect((await roster.list(id))[0]).toMatchObject({
            display: 'Ada',
            present: true,
        });
    });

    /**
     * A backup taken before the rules were tightened can carry fragments
     * they now refuse. Restoring it must still work.
     */
    it('restores a backup holding leftovers the rules now refuse', async () => {
        const restored = await backup.restore({
            version: 1,
            events: { e1: { name: 'Meeting', createdAt: 1 } },
            roster: {
                e1: { p1: { display: 'Ada' }, ghost: { present: true } },
                gone: { p2: { display: 'Orphan' } },
            },
        });

        expect(restored).toBe(1);
        expect((await roster.list('e1')).map(p => p.display)).toEqual(['Ada']);
        expect(await firebase.read(`${GROUP}/roster/gone`)).toBeNull();
    });

    it('refuses a file that is not a backup', async () => {
        await expect(backup.restore({ version: 9 })).rejects.toThrow(
            /not a backup/
        );
    });
});
