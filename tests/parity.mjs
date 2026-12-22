// Plays thousands of random turns through js/rules.js and schema.sql and demands identical results.
import assert from 'node:assert/strict';
import pg from 'pg';
import * as R from '../js/rules.js';

const db = new pg.Client({ connectionString: process.env.DB_LUDO || 'postgres://postgres@localhost:5432/ludo' });
await db.connect();
const sql = async (q, p) => (await db.query(q, p)).rows[0].s;
let seed = 12345;
const rand = n => { seed = (seed * 48271) % 2147483647; return seed % n; };
const seen = { roll: 0, move: 0, capture: 0, home: 0, forfeit: 0, pass: 0, finish: 0, over: 0, left: 0 };
const GAMES = +(process.env.GAMES || 25);
for (let g = 0; g < GAMES; g++) {
  const seats = [[0, 2], [0, 1, 2], [0, 1, 2, 3], [1, 3]][g % 4];
  let js = R.newState(seats);
  let db_ = await sql('select ludo_new_state($1) s', [seats]);
  assert.deepEqual(db_, js);
  let counted = 0, turns = 0;
  while (js.phase !== 'over') {
    assert.ok(++turns < 5000, 'game never ended');
    if (seats.length > 2 && g % 5 === 0 && turns === 60) {
      const who = js.seats[rand(js.seats.length)];
      js = R.leave(js, who); db_ = await sql('select ludo_leave($1,$2) s', [db_, who]);
    } else if (js.phase === 'roll') {
      const die = rand(6) + 1;
      js = R.roll(js, die); db_ = await sql('select ludo_roll($1,$2) s', [db_, die]);
    } else {
      const t = rand(4) === 0 ? js.valid[rand(js.valid.length)] : R.autoChoose(js);
      assert.equal(await sql('select ludo_auto($1) s', [db_]), R.autoChoose(js));
      js = R.move(js, t); db_ = await sql('select ludo_move($1,$2) s', [db_, t]);
    }
    assert.deepEqual(db_, js, `game ${g} turn ${turns}`);
    for (const e of js.events.filter(e => e.seq > counted)) {
      seen[e.type]++; if (e.captures?.length) seen.capture++; if (e.home) seen.home++;
    }
    counted = js.seq;
  }
  assert.equal(new Set(js.rankings).size, seats.length, 'everyone is ranked exactly once');
}
console.log(`PARITY OK: ${GAMES} full games, identical state after every step`, seen);
// Fairness of the server die
const { rows } = await db.query('select d, count(*)::int n from (select ludo_die() d from generate_series(1,60000)) x group by d order by d');
console.log('server die counts over 60k rolls:', rows.map(r => r.n).join(' '));
assert.ok(rows.length === 6 && rows.every(r => Math.abs(r.n - 10000) < 500));
await db.end();
