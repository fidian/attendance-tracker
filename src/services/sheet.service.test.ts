import { describe, expect, it } from 'vitest';
import {
    escapeCell,
    fromBackup,
    PRESENT_NO,
    PRESENT_YES,
    reportToRows,
    rosterToRows,
    rowsToPeople,
    safeFilename,
    safeHeading,
    toBackup,
    toCsv,
    unescapeCell,
} from './sheet.service';
import { parseCsv } from './csv.service';
import { ANSWER_MAX, NAME_MAX } from '../config';
import type { Person } from './roster.service';

const person = (
    id: string,
    display: string,
    extra: Record<string, string> = {},
    present = false
): Person => ({ id, display, extra, present });

const ROSTER = [
    person('p1', 'Harry P.', { First: 'Harry', Dept: 'Auror' }, true),
    person('p2', 'Hermione G.', { First: 'Hermione', Dept: 'Law' }),
];
const COLUMNS = ['First', 'Dept'];

describe('escapeCell / unescapeCell', () => {
    /**
     * These files are opened in Excel, so a leading = is a formula. This is
     * the one place a roster can carry something dangerous.
     */
    it('defuses every character Excel treats as a formula', () => {
        for (const value of ['=cmd|\'/c calc\'!A1', '+1+1', '-2+3', '@SUM(A1)']) {
            expect(escapeCell(value).startsWith("'")).toBe(true);
            expect(unescapeCell(escapeCell(value))).toBe(value);
        }
    });

    it('leaves an ordinary name alone', () => {
        for (const value of ['Harry P.', "O'Brien", 'Zoe, the elder', '007']) {
            expect(escapeCell(value)).toBe(value);
            expect(unescapeCell(value)).toBe(value);
        }
    });

    it('does not strip an apostrophe that belongs to the name', () => {
        expect(unescapeCell("'Tis Himself")).toBe("'Tis Himself");
    });
});

describe('toCsv', () => {
    it('quotes only what needs it', () => {
        expect(toCsv([['a', 'b,c', 'd"e', 'f\ng']])).toBe(
            'a,"b,c","d""e","f\ng"'
        );
    });

    it('round trips through the reader', () => {
        const rows = [
            ['Display', 'First'],
            ['Zoe, the elder', 'Zoe'],
            ['He said "hi"', 'X'],
            ['two\nlines', 'Y'],
        ];

        expect(parseCsv(toCsv(rows))).toEqual(rows);
    });
});

describe('rosterToRows', () => {
    it('is the display name then the remembered columns in order', () => {
        expect(rosterToRows(ROSTER, COLUMNS)).toEqual([
            ['Display', 'First', 'Dept'],
            ['Harry P.', 'Harry', 'Auror'],
            ['Hermione G.', 'Hermione', 'Law'],
        ]);
    });

    it('writes an empty cell for a column a person has no value for', () => {
        expect(rosterToRows([person('p1', 'Ada')], COLUMNS)[1]).toEqual([
            'Ada',
            '',
            '',
        ]);
    });

    it('ignores extras that are not remembered columns', () => {
        const rows = rosterToRows([person('p1', 'Ada', { Secret: 'x' })], COLUMNS);

        expect(rows[1]).toEqual(['Ada', '', '']);
    });
});

describe('reportToRows', () => {
    it('adds one column at the front and keeps everything else', () => {
        expect(reportToRows(ROSTER, COLUMNS)).toEqual([
            ['Present', 'Display', 'First', 'Dept'],
            [PRESENT_YES, 'Harry P.', 'Harry', 'Auror'],
            [PRESENT_NO, 'Hermione G.', 'Hermione', 'Law'],
        ]);
    });

    /** Yes/No rather than TRUE/FALSE: it is read by people, in a spreadsheet. */
    it('says yes and no', () => {
        expect(PRESENT_YES).toBe('Yes');
        expect(PRESENT_NO).toBe('No');
    });
});

describe('rowsToPeople', () => {
    it('takes the first column as the name and remembers the rest', () => {
        const result = rowsToPeople([
            ['Display', 'First', 'Dept'],
            ['Harry P.', 'Harry', 'Auror'],
        ]);

        expect(result.columns).toEqual(['First', 'Dept']);
        expect(result.people).toEqual([
            {
                display: 'Harry P.',
                extra: { First: 'Harry', Dept: 'Auror' },
                present: false,
            },
        ]);
    });

    it('skips rows with no name, and blank headings', () => {
        const result = rowsToPeople([
            ['Display', 'First', '', 'Dept'],
            ['Ada', 'A', 'ignored', 'Law'],
            ['', 'B', 'x', 'y'],
        ]);

        expect(result.columns).toEqual(['First', 'Dept']);
        expect(result.people).toHaveLength(1);
        expect(result.people[0].extra).toEqual({ First: 'A', Dept: 'Law' });
    });

    /** Two columns with one heading would collapse into a single key. */
    it('drops a repeated heading and says which', () => {
        const result = rowsToPeople([
            ['Display', 'Dept', 'dept'],
            ['Ada', 'Law', 'Other'],
        ]);

        expect(result.columns).toEqual(['Dept']);
        expect(result.duplicateColumns).toEqual(['dept']);
        expect(result.people[0].extra).toEqual({ Dept: 'Law' });
    });

    it('undoes the formula escaping on the way back in', () => {
        const result = rowsToPeople([
            ['Display', 'Note'],
            ["'=cmd", "'+1"],
        ]);

        expect(result.people[0].display).toBe('=cmd');
        expect(result.people[0].extra.Note).toBe('+1');
    });

    it('normalizes whitespace in the name', () => {
        expect(
            rowsToPeople([['Display'], ['  Ada   Byron ']]).people[0].display
        ).toBe('Ada Byron');
    });

    it('survives an empty sheet', () => {
        expect(rowsToPeople([]).people).toEqual([]);
        expect(rowsToPeople([['Display']]).people).toEqual([]);
    });
});

describe('the full CSV round trip', () => {
    it('gives back exactly what went in, column order included', () => {
        const out = rosterToRows(ROSTER, COLUMNS);
        const back = rowsToPeople(parseCsv(toCsv(out)));

        expect(back.columns).toEqual(COLUMNS);
        expect(back.people.map(p => p.display)).toEqual([
            'Harry P.',
            'Hermione G.',
        ]);
        expect(back.people[0].extra).toEqual({ First: 'Harry', Dept: 'Auror' });
    });

    /** The cases that quietly corrupt a roster if nobody looks. */
    it('keeps leading zeros, commas, quotes, unicode and formulas', () => {
        const tricky = [
            person('p1', '007 Bond', { Note: '0012' }),
            person('p2', 'Zoe, the elder', { Note: 'He said "hi"' }),
            person('p3', 'Zoë Ñuñez 日本', { Note: 'ok' }),
            person('p4', '=cmd|calc', { Note: '-1' }),
        ];
        const back = rowsToPeople(
            parseCsv(toCsv(rosterToRows(tricky, ['Note'])))
        );

        expect(back.people.map(p => p.display)).toEqual([
            '007 Bond',
            'Zoe, the elder',
            'Zoë Ñuñez 日本',
            '=cmd|calc',
        ]);
        expect(back.people.map(p => p.extra.Note)).toEqual([
            '0012',
            'He said "hi"',
            'ok',
            '-1',
        ]);
    });

    it('does not lose two people who share a display name', () => {
        const back = rowsToPeople(
            parseCsv(
                toCsv(
                    rosterToRows(
                        [person('p1', 'Sam', { Dept: 'A' }), person('p2', 'Sam', { Dept: 'B' })],
                        ['Dept']
                    )
                )
            )
        );

        expect(back.people).toHaveLength(2);
        expect(back.people.map(p => p.extra.Dept)).toEqual(['A', 'B']);
    });
});

describe('backup', () => {
    it('round trips', () => {
        const backup = toBackup(
            { e1: { name: 'M', columns: ['Dept'], createdAt: 5 } },
            {
                e1: {
                    p1: { display: 'Ada', extra: { Dept: 'Law' }, present: true },
                },
            }
        );

        expect(fromBackup(JSON.parse(JSON.stringify(backup)))).toEqual(backup);
    });

    /**
     * The rules now refuse a roster whose event is gone and a person with
     * no name. A database used before they did can hold both -- a tap that
     * landed just after somebody deleted the person or the event -- and one
     * such leftover in a backup would fail the whole restore.
     */
    it('leaves out what the database rules would refuse', () => {
        const restored = fromBackup({
            version: 1,
            events: {
                e1: { name: 'Kept' },
                e2: { columns: ['ghost'] },
            },
            roster: {
                e1: {
                    p1: { display: 'Ada', present: true },
                    p2: { present: true },
                },
                e2: { p3: { display: 'Orphan' } },
                gone: { p4: { display: 'Orphan too' } },
            },
        });

        expect(restored?.events).toEqual({
            e1: { name: 'Kept', columns: [], createdAt: 0 },
        });
        expect(restored?.roster).toEqual({
            e1: { p1: { display: 'Ada', extra: {}, present: true } },
        });
    });

    it('records when it was taken', () => {
        expect(toBackup({}, {}, new Date('2026-11-08T10:00:00Z')).exportedAt)
            .toBe('2026-11-08T10:00:00.000Z');
    });

    it('refuses a file that is not one of ours', () => {
        for (const raw of [null, 'x', 7, {}, { version: 2, events: {} }, { version: 1 }]) {
            expect(fromBackup(raw)).toBeNull();
        }
    });

    it('tolerates a backup with no roster at all', () => {
        expect(fromBackup({ version: 1, events: {} })?.roster).toEqual({});
    });
});

describe('safeFilename', () => {
    it('keeps a readable name and adds the extension', () => {
        expect(safeFilename('2026-11-08 Meeting', 'csv')).toBe(
            '2026-11-08 Meeting.csv'
        );
    });

    it('strips characters a filesystem would argue with', () => {
        expect(safeFilename('a/b\\c:d*e?"<>|', 'xlsx')).toBe('a b c d e.xlsx');
    });

    it('falls back when nothing usable is left', () => {
        expect(safeFilename('///', 'csv')).toBe('attendance.csv');
    });
});

/**
 * Column headings come from an imported file, so a roster passed between
 * leaders can carry a hostile heading exactly as it can a hostile name.
 */
describe('a hostile column heading', () => {
    it('is escaped on the way out', () => {
        const rows = rosterToRows(
            [person('p1', 'Ada', { '=cmd|calc': 'x' })],
            ['=cmd|calc']
        );

        expect(rows[0]).toEqual(['Display', "'=cmd|calc"]);
        expect(toCsv(rows).split('\r\n')[0]).toBe("Display,'=cmd|calc");
    });

    it('comes back as itself on the way in', () => {
        const back = rowsToPeople(
            parseCsv(
                toCsv(
                    rosterToRows(
                        [person('p1', 'Ada', { '=cmd|calc': 'x' })],
                        ['=cmd|calc']
                    )
                )
            )
        );

        expect(back.columns).toEqual(['=cmd|calc']);
        expect(back.people[0].extra).toEqual({ '=cmd|calc': 'x' });
    });

    it('is escaped in the report too', () => {
        expect(reportToRows([person('p1', 'Ada')], ['+evil'])[0]).toEqual([
            'Present',
            'Display',
            "'+evil",
        ]);
    });
});

describe('safeHeading', () => {
    /**
     * The bug: a heading becomes the key each answer is stored under, and
     * Realtime Database refuses `. # $ [ ] /` in a key, so a sheet with a
     * `Phone #` column failed the whole import with the SDK's "invalid key".
     */
    it('replaces every character a database key cannot hold', () => {
        const heading = safeHeading('No. # $ [x] a/b');

        expect(heading).not.toMatch(/[.#$[\]/]/);
        expect(heading).toBe('No\uff0e \uff03 \uff04 \uff3bx\uff3d a\uff0fb');
    });

    it('drops control characters', () => {
        expect(safeHeading('Dept\u0007\u007f')).toBe('Dept');
    });

    it('leaves an ordinary heading alone', () => {
        for (const heading of ['Dept', 'First name', 'E-mail', "Parent's phone"]) {
            expect(safeHeading(heading)).toBe(heading);
        }
    });

    it('cuts a heading to the length the rules accept', () => {
        expect(safeHeading('x'.repeat(NAME_MAX + 50))).toHaveLength(NAME_MAX);
    });
});

describe('rowsToPeople and the database limits', () => {
    it('stores a heading the database cannot take under a safe one, and says so', () => {
        const result = rowsToPeople([
            ['Display', 'Phone #', 'Dept'],
            ['Ada', '555', 'Law'],
        ]);

        expect(result.columns).toEqual([safeHeading('Phone #'), 'Dept']);
        expect(result.renamedColumns).toEqual(['Phone #']);
        expect(Object.keys(result.people[0].extra)).toEqual(result.columns);
    });

    it('reads a renamed heading back the same way on the next import', () => {
        const first = rowsToPeople([['Display', 'Dept/Unit'], ['Ada', 'A']]);
        const again = rowsToPeople(rosterToRows(
            first.people.map((p, i) => ({ ...p, id: `p${i}` })),
            first.columns
        ));

        expect(again.columns).toEqual(first.columns);
        expect(again.renamedColumns).toEqual([]);
    });

    /**
     * A cell past the rules' cap used to fail the import as "the database
     * refused that", which sent people off to check rules that were fine.
     */
    it('shortens what is too long, and counts it', () => {
        const result = rowsToPeople([
            ['Display', 'Notes'],
            ['n'.repeat(NAME_MAX + 1), 'a'.repeat(ANSWER_MAX + 1)],
            ['Ada', 'short'],
        ]);

        expect(result.people[0].display).toHaveLength(NAME_MAX);
        expect(result.people[0].extra.Notes).toHaveLength(ANSWER_MAX);
        expect(result.truncated).toBe(2);
    });

    it('reports nothing changed for an ordinary sheet', () => {
        const result = rowsToPeople([['Display', 'Dept'], ['Ada', 'Law']]);

        expect(result.renamedColumns).toEqual([]);
        expect(result.truncated).toBe(0);
    });
});
