import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileLegacyRows } from './reconcile-legacy.mjs';
const definitions=[{"id":"test","maxRedemptions":1},{"id":"another","maxRedemptions":3}];
const rows=[{"id":"synthetic","redemptions":{"test":[{"id":"dup","redeemedAt":"2026-01-01T00:00:00Z","note":"synthetic"},{"id":"dup","redeemedAt":"2026-02-30T00:00:00Z"}],"another":[{"id":"ok","redeemedAt":"2024-02-29T12:00:00-05:00"}],"unknown":[null],"bad":"not array"}}];
test('keeps every array element and every source row; flags unsafe imports',()=>{
 const r=reconcileLegacyRows(rows,definitions);
 assert.deepEqual(r.summary,{sourceRows:1,rawArrayRecords:4,eligibleForReviewedImport:1,recordsRequiringReview:3,structuralExceptions:1});
 assert.equal(r.records[1].redeemedAt,null);
 assert.equal(r.records[2].redeemedAt,'2024-02-29T12:00:00-05:00');
 assert.ok(r.records[0].flags.includes('duplicate_original_id'));
 assert.ok(r.records[1].flags.includes('duplicate_original_id'));
 assert.ok(r.records[3].flags.includes('unknown_coupon'));
 assert.equal(r.records[3].originalPayload,null);
 assert.deepEqual(r.snapshots[0].originalRow,rows[0]);
 assert.ok(r.records.every(x=>x.recipientId===null&&x.status===null));
 assert.deepEqual(r,reconcileLegacyRows(rows,definitions));
 assert.equal(new Set(r.records.map(x=>x.legacyKey)).size,4);
});
test('invalid or repeated books remain in snapshots and are flagged',()=>{
 const r=reconcileLegacyRows([{id:'a',redemptions:{}},{id:'a',redemptions:{}},null],definitions);
 assert.equal(r.snapshots.length,3);
 assert.equal(r.exceptions.length,2);
});
test('duplicate definitions fail closed',()=>{
 assert.throws(()=>reconcileLegacyRows([], [{id:'x',maxRedemptions:1},{id:'x',maxRedemptions:1}]));
});
