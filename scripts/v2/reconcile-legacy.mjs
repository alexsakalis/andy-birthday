// Pure read-only reconciliation. Never apply records without explicit review.
export function reconcileLegacyRows(rows, definitions) {
  if (!Array.isArray(rows) || !Array.isArray(definitions)) throw new TypeError("Expected arrays of raw rows and coupon definitions");
  const limits = new Map();
  for (const d of definitions) {
    if (!d || typeof d.id !== "string" || !d.id || !Number.isSafeInteger(d.maxRedemptions) || d.maxRedemptions < 1 || limits.has(d.id)) throw new Error("Invalid or duplicate coupon definition");
    limits.set(d.id,d.maxRedemptions);
  }
  const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
  const validTimestamp = v => {
    if (typeof v !== "string") return false;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.exec(v);
    if (!m) return false;
    const [,y,mo,d,h,mi,s,zone] = m;
    const year=Number(y), month=Number(mo), day=Number(d), leap=year%4===0&&(year%100!==0||year%400===0);
    const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
    if (year<1||month<1||month>12||day<1||day>days[month-1]||Number(h)>23||Number(mi)>59||Number(s)>59) return false;
    if(zone!=="Z"&&(Number(zone.slice(1,3))>23||Number(zone.slice(4,6))>59))return false;
    return Number.isFinite(Date.parse(v));
  };
  const records=[], exceptions=[], snapshots=[], seenBooks=new Set(), byId=new Map();
  for (let rowIndex=0;rowIndex<rows.length;rowIndex++) {
    const row=rows[rowIndex];
    snapshots.push({rowIndex,originalRow:row});
    if (!isObject(row)||typeof row.id!=="string"||!row.id||seenBooks.has(row.id)) {
      exceptions.push({rowIndex,reason:"invalid_or_duplicate_book"}); continue;
    }
    seenBooks.add(row.id);
    if(!isObject(row.redemptions)){exceptions.push({rowIndex,sourceBookId:row.id,reason:"malformed_redemptions_object"});continue;}
    for(const [couponId,history] of Object.entries(row.redemptions)){
      if(!Array.isArray(history)){exceptions.push({rowIndex,sourceBookId:row.id,couponId,reason:"malformed_history"});continue;}
      for(let i=0;i<history.length;i++){
        const raw=history[i];
        const flags=[];
        if(!limits.has(couponId))flags.push("unknown_coupon");
        if(limits.has(couponId)&&history.length>limits.get(couponId))flags.push("exceeds_current_allowance");
        if(!isObject(raw))flags.push("malformed_record");
        const originalId=isObject(raw)&&typeof raw.id==="string"&&raw.id.trim()?raw.id:null;
        const time=isObject(raw)&&validTimestamp(raw.redeemedAt)?raw.redeemedAt:null;
        if(!originalId)flags.push("missing_original_id");
        if(!time)flags.push("missing_or_invalid_timestamp");
        if(isObject(raw)&&raw.note!==undefined&&typeof raw.note!=="string")flags.push("invalid_note");
        const record={sourceBookId:row.id,couponId,ordinal:i+1,legacyKey:JSON.stringify([row.id,couponId,i+1]),originalRedemptionId:originalId,redeemedAt:time,recipientId:null,status:null,note:isObject(raw)&&typeof raw.note==="string"?raw.note:null,originalPayload:raw,flags};
        records.push(record);
        if(originalId){const key=JSON.stringify([row.id,originalId]);const group=byId.get(key)??[];group.push(record);byId.set(key,group);}
      }
    }
  }
  for(const group of byId.values())if(group.length>1)for(const r of group)r.flags.push("duplicate_original_id");
  return {snapshots,records,exceptions,summary:{sourceRows:rows.length,rawArrayRecords:records.length,eligibleForReviewedImport:records.filter(r=>r.flags.length===0).length,recordsRequiringReview:records.filter(r=>r.flags.length>0).length,structuralExceptions:exceptions.length}};
}
