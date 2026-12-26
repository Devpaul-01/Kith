import{format,formatDistanceToNow,parseISO,isValid}from'date-fns';
export function formatDate(d?:string|null,fmt='MMM d, yyyy'):string{if(!d)return'—';const p=parseISO(d);return isValid(p)?format(p,fmt):'—';}
export function formatDateShort(d?:string|null){return formatDate(d,'MMM d');}
export function formatDateTime(d?:string|null){return formatDate(d,'MMM d, yyyy h:mm a');}
export function timeAgo(d?:string|null):string{if(!d)return'—';const p=parseISO(d);return isValid(p)?formatDistanceToNow(p,{addSuffix:true}):'—';}
export function daysUntil(d:string):number{const t=parseISO(d),now=new Date();now.setHours(0,0,0,0);return Math.ceil((t.getTime()-now.getTime())/86400000);}

/** E2E-10: "Today" is only for day 0. A past event used to read "Today" because every n <= 0 did. */
export function daysUntilLabel(n:number):string{
  if(n>0)return`${n}d left`;
  if(n===0)return'Today';
  if(n===-1)return'Yesterday';
  return`${-n}d ago`;
}


// Midnight at the start of a date-input value ("YYYY-MM-DD") in the viewer's own time
// zone, optionally some days later. null for anything else (an empty input).
function localMidnight(day: string, addDays = 0): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const date = new Date(2000, 0, 1);
  // setFullYear, not the constructor: new Date(2, ...) would mean 1902, and a date input
  // reports years like 0002 while one is still being typed.
  date.setFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + addDays);
  date.setHours(0, 0, 0, 0);
  return date;
}

/**
 * The first instant of a picked day in the viewer's time zone. Dates on screen are shown
 * in local time, so filtering "Mar 10" has to mean the local Mar 10, not the UTC one.
 */
export function localDayStartIso(day: string): string | null {
  return localMidnight(day)?.toISOString() ?? null;
}

/** The last instant of that local day, to the microsecond the database stores. */
export function localDayEndIso(day: string): string | null {
  const next = localMidnight(day, 1);
  return next ? new Date(next.getTime() - 1).toISOString().replace(/Z$/, '999Z') : null;
}
