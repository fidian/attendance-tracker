import { readFileSync } from 'node:fs';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment,
    type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { ANSWER_MAX, NAME_MAX } from '../src/config';

/**
 * The rules are the whole of this app's access control: there is no sign-in,
 * and the group id is the key. Run against the Realtime Database emulator by
 * `npm run test:emulator`, which loads `database.rules.json` as written.
 *
 * Every id here is invented. Never put a real group id in this file.
 */
const GROUP = 'TESTgroupAAAAAAAAAAAAA';
const OTHER = 'TESTgroupBBBBBBBBBBBBBB';
const G = `groups/${GROUP}`;

let env: RulesTestEnvironment;

/** What an unauthenticated browser holding the group id can do. */
const db = () => env.unauthenticatedContext().database();

/** Writes past the rules, to set up the state a test starts from. */
const seed = (value: unknown) =>
    env.withSecurityRulesDisabled(async context => {
        await context.database().ref(G).set(value);
    });

const EVENT = { name: 'Meeting', columns: ['Dept'], createdAt: 1 };
const PERSON = { display: 'Ada L.', extra: { Dept: 'Law' }, present: false };

beforeAll(async () => {
    env = await initializeTestEnvironment({
        projectId: 'demo-attendance',
        database: {
            rules: readFileSync(
                new URL('./database.rules.json', import.meta.url),
                'utf8'
            ),
        },
    });
});

afterAll(async () => {
    await env?.cleanup();
});

beforeEach(async () => {
    await env.clearDatabase();
    await seed({
        meta: { createdAt: 1 },
        events: { e1: EVENT },
        roster: { e1: { p1: PERSON } },
    });
});

describe('finding a group', () => {
    it('cannot list the groups', async () => {
        await assertFails(db().ref('groups').get());
        await assertFails(db().ref().get());
    });

    it('cannot read or write under an id too short to be one', async () => {
        await assertFails(db().ref('groups/short').get());
        await assertFails(
            db().ref('groups/short/meta/createdAt').set(1)
        );
    });

    it('cannot use characters outside the id alphabet', async () => {
        await assertFails(
            db().ref('groups/aaaaaaaaaaaaaaaaaaaaa%2B').get()
        );
    });

    it('reads and writes under a well-formed id', async () => {
        await assertSucceeds(db().ref(G).get());
        await assertSucceeds(db().ref(`${G}/events/e1/name`).set('Renamed'));
    });

    /**
     * A known limit, documented in the README: the rules cannot tell one
     * well-formed id from another, so anybody holding the database address
     * can start a group of their own.
     */
    it('lets anyone start a new group under an id they invent', async () => {
        await assertSucceeds(
            db().ref(`groups/${OTHER}/meta/createdAt`).set(2)
        );
    });
});

describe('keeping a group alive', () => {
    it('refuses to delete a group', async () => {
        await assertFails(db().ref(G).remove());
        await assertFails(db().ref(G).set(null));
    });

    it('deletes the last event and its roster while meta remains', async () => {
        await assertSucceeds(
            db().ref(G).update({ 'events/e1': null, 'roster/e1': null })
        );
    });

    it('refuses to delete the last event when nothing else holds the group', async () => {
        await seed({ events: { e1: EVENT } });

        await assertFails(db().ref(`${G}/events/e1`).remove());
    });

    /**
     * Also documented: "cannot empty a group" stops a DELETE, not somebody
     * holding the key. A backup restore needs to replace everything in one
     * write, and so can anyone else.
     */
    it('lets one write replace everything as long as something is left', async () => {
        await assertSucceeds(db().ref(G).set({ meta: { createdAt: 3 } }));
    });
});

describe('the shapes accepted', () => {
    it('refuses anything the app does not write', async () => {
        await assertFails(db().ref(`${G}/junk`).set('x'));
        await assertFails(db().ref(`${G}/meta/other`).set(1));
        await assertFails(db().ref(`${G}/meta/createdAt`).set('soon'));
        await assertFails(db().ref(`${G}/events/e1/other`).set('x'));
        await assertFails(db().ref(`${G}/roster/e1/p1/other`).set('x'));
    });

    it('accepts an event as the app creates one', async () => {
        await assertSucceeds(
            db().ref(`${G}/events/e2`).set({ name: 'Next', columns: [], createdAt: 2 })
        );
    });

    it('refuses an event with no name or an empty one', async () => {
        await assertFails(db().ref(`${G}/events/e2`).set({ createdAt: 2 }));
        await assertFails(
            db().ref(`${G}/events/e2`).set({ name: '', createdAt: 2 })
        );
        await assertFails(
            db().ref(`${G}/events/e2`).set({ name: 7, createdAt: 2 })
        );
    });

    it(`caps an event name at ${NAME_MAX} characters`, async () => {
        await assertSucceeds(
            db().ref(`${G}/events/e1/name`).set('x'.repeat(NAME_MAX))
        );
        await assertFails(
            db().ref(`${G}/events/e1/name`).set('x'.repeat(NAME_MAX + 1))
        );
    });

    it(`caps a column heading at ${NAME_MAX} characters`, async () => {
        await assertSucceeds(
            db().ref(`${G}/events/e1/columns`).set(['x'.repeat(NAME_MAX)])
        );
        await assertFails(
            db().ref(`${G}/events/e1/columns`).set(['x'.repeat(NAME_MAX + 1)])
        );
    });

    it('accepts a person as the app writes one', async () => {
        await assertSucceeds(
            db().ref(`${G}/roster/e1/p2`).set({ display: 'Zoe', present: true })
        );
        await assertSucceeds(db().ref(`${G}/roster/e1/p1/present`).set(true));
    });

    it('refuses presence that is not a boolean', async () => {
        await assertFails(db().ref(`${G}/roster/e1/p1/present`).set('yes'));
    });

    it(`caps a name at ${NAME_MAX} and an answer at ${ANSWER_MAX}`, async () => {
        const person = `${G}/roster/e1/p1`;

        await assertSucceeds(
            db().ref(`${person}/display`).set('x'.repeat(NAME_MAX))
        );
        await assertFails(
            db().ref(`${person}/display`).set('x'.repeat(NAME_MAX + 1))
        );
        await assertSucceeds(
            db().ref(`${person}/extra/Dept`).set('x'.repeat(ANSWER_MAX))
        );
        await assertFails(
            db().ref(`${person}/extra/Dept`).set('x'.repeat(ANSWER_MAX + 1))
        );
    });
});

/**
 * Leftovers that used to be accepted. A tap, an import or a rename that
 * lands just after another phone deleted the person or the event wrote a
 * fragment the app can never show: a person with no name, a roster with no
 * event. They sat in the database and in every backup.
 */
describe('writes that would leave a fragment behind', () => {
    it('refuses a tap on somebody who has been deleted', async () => {
        await assertFails(db().ref(`${G}/roster/e1/gone/present`).set(true));
    });

    it('refuses a roster for an event that does not exist', async () => {
        await assertFails(
            db().ref(`${G}/roster/gone/p1`).set({ display: 'Ada' })
        );
    });

    it('refuses a rename or new columns for a deleted event', async () => {
        await assertFails(db().ref(`${G}/events/gone/name`).set('Back'));
        await assertFails(db().ref(`${G}/events/gone/columns`).set(['Dept']));
    });

    it('accepts an event and its roster written together', async () => {
        await assertSucceeds(
            db().ref(G).update({
                'events/e2': { name: 'Restored', createdAt: 2 },
                'roster/e2/p1': { display: 'Ada' },
            })
        );
    });

    it('still deletes a person, or a whole roster', async () => {
        await assertSucceeds(db().ref(`${G}/roster/e1/p1`).remove());
        await assertSucceeds(db().ref(`${G}/roster/e1`).remove());
    });
});
