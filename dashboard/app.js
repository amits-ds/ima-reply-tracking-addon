// Public dashboard: draws data/cube.json (format ima-cube-1) and nothing else. The math is in cube.js.
// Every text from the file goes in through textContent, never as HTML.
'use strict';
const T = {
  he: {
    sample: 'קובץ לדוגמה: כל המספרים בעמוד הזה הומצאו. אלה לא נתונים אמיתיים.',
    lang: 'English', howLink: 'איך זה נספר ואיך בודקים',
    eyebrow: 'מעקב תגובות הר"י',
    h1: 'כמה זמן לוקח להר"י לתת תשובה של ממש?',
    lede: 'רופאות ורופאים חברי הר"י מתעדים את הפניות שלהם להסתדרות ואת התשובות שקיבלו. כאן מוצגים הנתונים המצטברים בלבד, בלי שמות.',
    ledeSupp: (n, m) => ` קבוצה של פחות מ־${n} פניות או של פחות מ־${m} חברים לא מוצגת, כדי לשמור על פרטיות.`,
    stampAsOf: 'נתונים עד ', stampDaily: 'מתעדכן כל יום', stampSeal: 'חתימה יומית של ', stampDefs: 'הגדרות: גרסת ', download: 'הורדת קובץ הנתונים',
    colTitle: 'אנחנו בפיילוט, ולכן אין כאן עדיין מספרים', colText: 'נתוני הפיילוט משמשים רק לבדיקת הכלי. מספרים מהפיילוט שהוצגו כאן עד 25 בדצמבר 2026 הוסרו. אחרי ההשקה הכללית יתפרסמו כאן מספרים חדשים.',
    period: 'תקופה', topic: 'נושא', stage: 'שלב בקריירה', pos: 'אל מי נשלחה הפנייה', verified: 'רק חברים עם תשובות מאומתות (DKIM)', reset: 'איפוס',
    all: 'הכול', allTime: 'כל התקופה', p3: '3 החודשים האחרונים', p6: '6 החודשים האחרונים', p12: '12 החודשים האחרונים',
    k1: 'זמן חציוני עד תשובה של ממש', k1u: 'ימים', k1s: (w) => `${w} ימי עבודה`, k1un: (u) => `${u} תשובות עוד לא דורגו`,
    k2: 'קיבלו תשובה של ממש תוך 14 יום', k2s: 'אומדן Kaplan-Meier, כולל פניות שעוד פתוחות',
    k3: 'עדיין בלי תשובה של ממש אחרי 30 יום', k3s: 'אישור קבלה בלבד לא נחשב לתשובה',
    k4: 'פניות בחישוב', k4s: (m) => `מ־${m} חברים`, notReached: 'טרם',
    kmTitle: 'כמה קיבלו תשובה, יום אחרי יום', kmQ: 'אחוז הפניות שכבר קיבלו תשובה, לפי מספר הימים מאז שנשלחו.',
    kmHelpful: 'תשובה מועילה', unitCal: 'ימים', unitWork: 'ימי עבודה', kmDaysW: 'ימי עבודה מאז הפנייה',
    cover: (a, b) => `מההתכתבויות עם הר"י שהתוסף מצא בתיבות הדואר של החברים נמצאות במעקב (לפי ${a} מתוך ${b} החברים בבחירה הזו).`,
    coverHow: 'החברים בוחרים במה לעקוב. כיסוי נמוך יכול להטות את המספרים, למשל אם עוקבים בעיקר אחרי מקרים שהסתבכו.',
    fuTitle: 'כמה פעמים צריך לחזור ולפנות?', fuQ: 'פניות חוזרות שנשלחו לפני תשובה של ממש, או עד היום אם היא לא הגיעה.',
    fuAvg: 'פניות חוזרות בממוצע לכל פנייה', fuLabels: ['בלי פנייה חוזרת', 'פעם אחת', 'פעמיים', '3 פעמים ומעלה'],
    fuHow: 'פנייה חוזרת שנשלחה כהתכתבות חדשה ב־Gmail ולא כתשובה באותה התכתבות נספרת כפנייה נפרדת, ולכן המספר כאן נמוך מעט מהאמת.',
    byRep: 'מי ענה', brQRep: 'מספר התשובות של ממש לפי התפקיד שענה, וכמה מהן היו מועילות.', brRepVal: (n, p) => `${n} תשובות · ${p} מועילות`,
    kmSubst: 'תשובה של ממש', kmAny: 'תגובה כלשהי (כולל "התקבל")', kmDays: 'ימים מאז הפנייה', kmWaiting: 'קיבלו תשובה',
    kmHow: 'תשובה של ממש = תשובה שהחבר דירג כמועילה, כלא מועילה או כסירוב. אישור קבלה או הפניה בלי תוכן לא עוצרים את השעון. פניות שעדיין פתוחות נספרות עד היום האחרון שבו נצפו (Kaplan-Meier), כך שפניות חדשות לא מטות את התמונה. הדיוק הוא ליום: תשובה שהגיעה אחרי 3.7 ימים נספרת כתשובה עד היום הרביעי, ולכן גם החציון מעוגל כלפי מעלה ליום שלם. ימי עבודה = בלי שישי, שבת וחגים.',
    outTitle: 'איך כל פנייה הסתיימה', outQ: 'כל פנייה נספרת פעם אחת, לפי התוצאה הטובה ביותר שהגיעה.',
    o: { helpful: 'תשובה מועילה', resolved: 'נפתרה בדרך אחרת', unhelpful: 'תשובה לא מועילה', refusal: 'סירוב לעזור', 'non-answer': 'רק אישור קבלה', silent: 'שתיקה (14+ יום)', unrated: 'תשובה שעוד לא דורגה', open: 'עדיין פתוחה' },
    outHow: 'הסדר: מועילה > נפתרה בדרך אחרת > לא מועילה > סירוב > רק אישור קבלה > תשובה שעוד לא דורגה > שתיקה > פתוחה. בגרף הן מסודרות לפי כיוון: טוב, רע, ועוד לא ידוע. "נפתרה בדרך אחרת" = החבר סימן שקיבל מענה בטלפון או בפגישה.',
    trTitle: 'האם זה משתפר?', trQ: 'אחוז הפניות שקיבלו תשובה של ממש תוך 14 יום, לפי חודש השליחה.',
    trProvisional: 'עדיין נספר', trHidden: 'מוסתר',
    trHow: (n, m) => `בחודש האחרון חלק מהפניות עוד לא הגיעו ל־14 יום, ולכן העמודה בהירה ועשויה להשתנות. חודש עם פחות מ־${n} פניות או פחות מ־${m} חברים מוסתר.`,
    brTitle: 'לפי נושא, נמען, מי ענה ושלב', brQ: 'זמן חציוני עד תשובה של ממש, בימים.', byTopic: 'נושא', byPos: 'נמען', byStage: 'שלב',
    brHidden: 'מוסתר: קבוצה קטנה, או כדי שלא יהיה אפשר לחשב קבוצה קטנה',
    brVal: (d, n) => `${d} ימים · ${n} פניות`, brNR: (n) => `חציון טרם הושג · ${n} פניות`,
    posNote: 'פנייה שנשלחה לכמה תפקידים נספרת אצל כל אחד מהם, ולכן סכום השורות גדול ממספר הפניות.',
    brHow: 'נמען = התפקיד שאליו נשלחה הפנייה, לפי רשימת הנמענים שהייתה בתוקף ביום השליחה; "מי ענה" = התפקיד שנתן את התשובה של ממש הראשונה. תפקיד שממלא אדם אחד מוצג בשם התפקיד. כשקבוצה אחת מוסתרת, מוסתרת גם הקטנה שאחריה, כדי שלא יהיה אפשר לחשב אותה מהסך הכול.',
    supp: (n, m) => `בבחירה הזו יש פחות מ־${n} פניות או פחות מ־${m} חברים, ולכן לא מוצגים מספרים. נסו להרחיב את הסינון.`,
    tbl: 'הצגה כטבלה', how: 'איך זה נספר', day: 'יום', month: 'חודש', n: 'פניות', pct: 'אחוז',
    footer: ['כל מספר כאן מחושב מקובץ מצטבר שמתפרסם פעם ביום. הקובץ לא כולל שורה לכל פנייה, אלא רק ספירות לכל צירוף מסננים, ותאים קטנים מוסתרים בו כבר לפני הפרסום.',
      'כל פרסום מתוארך ומציין מאיזה יום של נתונים חתומים הוא חושב, וכל הקבצים הקודמים נשמרים בהיסטוריה הציבורית של המאגר, כך שאפשר לבדוק בדיעבד שהמספרים נשענו על נתונים שהיו קיימים באותו יום.',
      'מה לא ניתן לאמת: שתיקה (היעדר תשובה לא משאיר חתימה), והדירוג עצמו, שהוא שיקול הדעת של החבר. לכן אפשר לראות כל מספר גם רק על חברים שיש להם תשובות מאומתות.'],
    months: ['ינו׳', 'פבר׳', 'מרץ', 'אפר׳', 'מאי', 'יוני', 'יולי', 'אוג׳', 'ספט׳', 'אוק׳', 'נוב׳', 'דצמ׳'],
    stages: { intern: 'סטאז\'ר/ית', resident: 'מתמחה', specialist: 'מומחה/ית', senior: 'בכיר/ה', na: 'לא רוצה לציין', unknown: 'לא ידוע' },
  },
  en: {
    sample: 'Sample file: every number on this page is invented. This is not real data.',
    lang: 'עברית', howLink: 'How it is counted, and how to check it',
    eyebrow: 'IMA reply tracking',
    h1: 'How long does the IMA take to give a real answer?',
    lede: 'Doctors who are IMA members log their inquiries to the union and the replies they get. This page shows the totals only, with no names.',
    ledeSupp: (n, m) => ` A group of fewer than ${n} inquiries or ${m} members is not shown, to protect privacy.`,
    stampAsOf: 'Data up to ', stampDaily: 'Updated daily', stampSeal: 'Daily seal of ', stampDefs: 'Definitions: version of ', download: 'Download the data file',
    colTitle: 'We are in a pilot, so there are no numbers here yet', colText: 'Pilot data is used only to test the tool. Pilot numbers shown here until 25 December 2026 were removed. New numbers will be published here after the general launch.',
    period: 'Period', topic: 'Topic', stage: 'Career stage', pos: 'Sent to', verified: 'Only members with verified (DKIM) replies', reset: 'Reset',
    all: 'All', allTime: 'All time', p3: 'Last 3 months', p6: 'Last 6 months', p12: 'Last 12 months',
    k1: 'Median time to a real answer', k1u: 'days', k1s: (w) => `${w} working days`, k1un: (u) => `${u} replies not rated yet`,
    k2: 'Got a real answer within 14 days', k2s: 'Kaplan-Meier estimate, open inquiries included',
    k3: 'Still no real answer after 30 days', k3s: 'a receipt alone does not count as an answer',
    k4: 'Inquiries counted', k4s: (m) => `from ${m} members`, notReached: 'not yet',
    kmTitle: 'Answered, day by day', kmQ: 'Share of inquiries that got an answer, by days since they were sent.',
    kmHelpful: 'Helpful answer', unitCal: 'Days', unitWork: 'Working days', kmDaysW: 'working days since the inquiry',
    cover: (a, b) => `of the IMA conversations the add-on found in members' mailboxes are tracked (from ${a} of the ${b} members in this selection).`,
    coverHow: 'Members choose what to track. Low coverage can skew the numbers, for example if members mostly track cases that went wrong.',
    fuTitle: 'How often do members have to chase?', fuQ: 'Follow-ups sent before a real answer, or so far if none came.',
    fuAvg: 'follow-ups per inquiry on average', fuLabels: ['No follow-up', 'Once', 'Twice', '3 times or more'],
    fuHow: 'A follow-up sent as a new Gmail conversation, not as a reply in the same one, counts as a separate inquiry, so this number runs slightly low.',
    byRep: 'Answered by', brQRep: 'Real answers by the position that gave them, and how many of them were helpful.', brRepVal: (n, p) => `${n} answers · ${p} helpful`,
    kmSubst: 'Real answer', kmAny: 'Any reply (incl. "received")', kmDays: 'days since the inquiry', kmWaiting: 'answered',
    kmHow: 'A real answer is a reply the member rated helpful, unhelpful or a refusal. A receipt or a referral without content does not stop the clock. Open inquiries count up to the last day they were observed (Kaplan-Meier), so recent inquiries do not skew the picture. Resolution is one day: a reply after 3.7 days counts as answered by day 4, so the median is rounded up to a whole day. Working days leave out Fridays, Saturdays and holidays.',
    outTitle: 'How each inquiry ended', outQ: 'Each inquiry counts once, by the best outcome it reached.',
    o: { helpful: 'Helpful answer', resolved: 'Resolved elsewhere', unhelpful: 'Unhelpful answer', refusal: 'Refused to help', 'non-answer': 'Receipt only', silent: 'Silence (14+ days)', unrated: 'Reply not rated yet', open: 'Still open' },
    outHow: 'Order: helpful > resolved elsewhere > unhelpful > refusal > receipt only > reply not rated yet > silence > open. The bar groups them by direction: good, bad, not known yet. "Resolved elsewhere" = the member marked it answered by phone or in a meeting.',
    trTitle: 'Is it getting better?', trQ: 'Share of inquiries that got a real answer within 14 days, by the month they were sent.',
    trProvisional: 'still counting', trHidden: 'hidden',
    trHow: (n, m) => `In the latest month some inquiries have not reached 14 days yet, so its column is lighter and may change. A month with fewer than ${n} inquiries or ${m} members is hidden.`,
    brTitle: 'By topic, recipient, who answered and stage', brQ: 'Median time to a real answer, in days.', byTopic: 'Topic', byPos: 'Sent to', byStage: 'Stage',
    brHidden: 'Hidden: a small group, or so a small group cannot be worked out',
    brVal: (d, n) => `${d} days · ${n} inquiries`, brNR: (n) => `median not reached · ${n} inquiries`,
    posNote: 'An inquiry sent to several positions counts in each of them, so the rows add up to more than the number of inquiries.',
    brHow: 'Sent to = the position the inquiry went to, from the recipient list in force on the day it was sent; answered by = the position that gave the first real answer. A position held by one person is shown by the position\'s name. When one group is hidden, the next smallest is hidden too, so it cannot be worked out from the total.',
    supp: (n, m) => `This selection has fewer than ${n} inquiries or ${m} members, so no numbers are shown. Try a wider filter.`,
    tbl: 'Show as a table', how: 'How it is counted', day: 'Day', month: 'Month', n: 'Inquiries', pct: 'Share',
    footer: ['Every number here comes from an aggregate file published once a day. It has no row per inquiry, only counts for each combination of filters, and small cells are blanked before it is published.',
      'Each publication is dated and names the day of sealed data it was computed from, and every earlier file stays in the public repository\'s history, so anyone can later check that the numbers rest on data that existed that day.',
      'What cannot be verified: silence (no reply leaves no signature) and the rating itself, which is the member\'s judgment. That is why every number can also be seen for members with verified replies only.'],
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    stages: { intern: 'Intern', resident: 'Resident', specialist: 'Specialist', senior: 'Senior', na: 'Prefer not to say', unknown: 'Unknown' },
  },
};
let lang = 'he';
try { lang = localStorage.getItem('dash-lang') || 'he'; } catch (e) { /* storage blocked: Hebrew */ }
const t = (k) => T[lang][k];
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const fmt1 = (x) => (Math.round(x * 10) / 10).toLocaleString(lang === 'he' ? 'he-IL' : 'en-GB', { maximumFractionDigits: 1 });
const pct = (x) => Math.round(x * 100) + '%';
const OUT = ['helpful', 'resolved', 'unhelpful', 'refusal', 'non-answer', 'silent', 'unrated', 'open'];   // drawn by direction

let cube = null, find = null, H = 60, SUPP = null;
const F = { period: '12m', topic: 'all', stage: 'all', position: 'all', verified: false, by: 'topic', unit: 'cal' };
const num = (v) => (v === 'all' ? null : +v);
const query = (over) => Object.assign({ slice: F.period, topic: num(F.topic), stage: num(F.stage), position: num(F.position), verified: F.verified }, over);
const suppText = () => t('supp')(SUPP ? SUPP.minInquiries : 10, SUPP ? SUPP.minMembers : 5);
const labelOf = (dim, i) => {
  const v = cube.labels[dim][i];
  return dim === 'stage' ? (T[lang].stages[v] || v) : v;
};

// ------------------------------------------------------------------ headline numbers
function renderKpis(st) {
  const k = $('kpis'); k.replaceChildren();
  if (!st) { const s = el('div', 'suppressed', suppText()); s.style.gridColumn = '1 / -1'; k.append(s); return; }
  const tile = (label, value, unit, sub, lead) => {
    const d = el('div', 'kpi' + (lead ? ' lead' : '')); d.append(el('div', 'label', label));
    const v = el('div', 'value', value); if (unit) { v.append(' '); v.append(el('small', '', unit)); }
    d.append(v); for (const s of [].concat(sub)) if (s) d.append(el('div', 'sub', s)); return d;
  };
  const unrated = st.outcome.unrated || 0;
  k.append(
    tile(t('k1'), st.med === null ? t('notReached') : fmt1(st.med), st.med === null ? '' : t('k1u'),
      [st.medW === null ? '' : t('k1s')(fmt1(st.medW)), unrated ? t('k1un')(unrated) : ''], true),
    tile(t('k2'), pct(st.p14), '', t('k2s')),
    tile(t('k3'), pct(st.p30), '', t('k3s')),
    tile(t('k4'), st.n.toLocaleString(), '', t('k4s')(st.members)));
  const cv = st.coverage;
  if (cv && cv.found > 0) {   // coverage next to the headline (guardrails): members choose what they track
    const share = cv.registered / cv.found;
    const c = el('div', 'cover'); const meter = el('div', 'meter'); const f = el('i'); f.style.width = pct(Math.min(1, share)); meter.append(f);
    const txt = el('p'); txt.append(el('strong', '', pct(share)), document.createTextNode(' ' + t('cover')(cv.members, st.members)));
    c.append(meter, txt, el('p', 'how', t('coverHow'))); k.append(c);
  }
}

// ------------------------------------------------------------------ answered-so-far curve (1 - Kaplan-Meier S)
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const a in attrs) e.setAttribute(a, attrs[a]); return e; };
const ans = (curve, d) => 1 - Cube.at(curve, d);   // share answered by day d
function renderKm(st) {
  const box = $('km'); box.replaceChildren();
  const lg = $('kmLegend'); lg.replaceChildren();
  for (const [key, label] of [['--s-subst', t('kmSubst')], ['--s-help', t('kmHelpful')], ['--s-any', t('kmAny')]]) {
    const s = el('span'); const k = el('i', 'key-line'); k.style.borderColor = `var(${key})`; s.append(k, document.createTextNode(label)); lg.append(s);
  }
  $('kmTable').replaceChildren();
  if (!st) { box.append(el('div', 'suppressed', suppText())); return; }
  const W_ = F.unit === 'work', c = st.curves, u = W_ ? 'work' : 'cal';
  const series = [['--s-any', c.any[u], t('kmAny')], ['--s-help', c.helpful[u], t('kmHelpful')], ['--s-subst', c.substantive[u], t('kmSubst')]].filter((s) => s[1]);
  const W = 640, Hh = 280, L = 40, Rm = 96, Tm = 10, B = 34, pw = W - L - Rm, ph = Hh - Tm - B;
  const x = (d) => L + (Math.min(d, H) / H) * pw, y = (s) => Tm + (1 - s) * ph;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${Hh}`, role: 'img', 'aria-label': t('kmTitle') });
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append(svgEl('line', { x1: L, x2: L + pw, y1: y(v), y2: y(v), stroke: 'var(--grid)', 'stroke-width': 1 }));
    const tx = svgEl('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }); tx.textContent = Math.round(v * 100) + '%'; svg.append(tx);
  }
  for (const d of [0, 7, 14, 30, 45, 60].filter((d) => d <= H)) { const tx = svgEl('text', { x: x(d), y: Hh - B + 18, 'text-anchor': 'middle' }); tx.textContent = d; svg.append(tx); }
  const xl = svgEl('text', { x: L + pw / 2, y: Hh - 2, 'text-anchor': 'middle' }); xl.textContent = t(W_ ? 'kmDaysW' : 'kmDays'); svg.append(xl);
  svg.append(svgEl('line', { x1: x(14), x2: x(14), y1: Tm, y2: Tm + ph, stroke: 'var(--axis)', 'stroke-width': 1 }));
  svg.append(svgEl('line', { x1: L, x2: L + pw, y1: Tm + ph, y2: Tm + ph, stroke: 'var(--axis)', 'stroke-width': 1 }));
  const ends = [];
  for (const [col, curve] of series) {
    let p = `M${x(0)},${y(0)}`;
    for (let d = 1; d <= H; d++) p += `H${x(d)}V${y(ans(curve, d))}`;
    const last = ans(curve, H);
    svg.append(svgEl('path', { d: p, fill: 'none', stroke: `var(${col})`, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    svg.append(svgEl('circle', { cx: x(H), cy: y(last), r: 4, fill: `var(${col})`, stroke: 'var(--card)', 'stroke-width': 2 }));
    ends.push([y(last), last]);
  }
  ends.forEach(([yy, v], i) => {   // direct end labels, each left off when it would collide with another
    if (ends.some(([y2], j) => j !== i && Math.abs(y2 - yy) < 14)) return;
    const tx = svgEl('text', { x: x(H) + 10, y: yy + 4, class: 't-ink' }); tx.textContent = pct(v); svg.append(tx);
  });
  const cross = svgEl('line', { y1: Tm, y2: Tm + ph, stroke: 'var(--ink-2)', 'stroke-width': 1, opacity: 0 }); svg.append(cross);
  const hit = svgEl('rect', { x: L, y: Tm, width: pw, height: ph, fill: 'transparent', tabindex: 0 }); svg.append(hit);
  box.append(svg);
  const tip = el('div', 'tip'); tip.hidden = true; box.append(tip);
  const show = (d) => {
    d = Math.max(0, Math.min(H, Math.round(d)));
    cross.setAttribute('x1', x(d)); cross.setAttribute('x2', x(d)); cross.setAttribute('opacity', 1);
    tip.replaceChildren(el('div', '', `${W_ ? t('unitWork') : t('day')} ${d} · ${t('kmWaiting')}`));
    for (const [col, curve, label] of series.slice().reverse()) {
      const r = el('div', 'row'); const k = el('i', 'k'); k.style.borderColor = `var(${col})`;
      r.append(k, el('strong', '', pct(ans(curve, d))), el('span', '', label)); tip.append(r);
    }
    tip.hidden = false;
    const bw = box.clientWidth, px = (x(d) / W) * bw; tip.style.top = '8px';
    tip.style.left = (px > bw / 2 ? Math.max(0, px - tip.offsetWidth - 12) : Math.min(px + 12, bw - tip.offsetWidth)) + 'px';
  };
  const hide = () => { tip.hidden = true; cross.setAttribute('opacity', 0); };
  let kd = 14;
  hit.addEventListener('pointermove', (e) => { const r = svg.getBoundingClientRect(); show(((e.clientX - r.left) / r.width * W - L) / pw * H); });
  hit.addEventListener('pointerleave', hide); hit.addEventListener('blur', hide);
  hit.addEventListener('focus', () => show(kd));
  hit.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    kd = Math.max(0, Math.min(H, kd + (e.key === 'ArrowRight' ? 1 : -1))); show(kd); e.preventDefault();
  });
  const tb = el('table'); const hr = el('tr');
  hr.append(el('th', '', t(W_ ? 'unitWork' : 'day')), ...series.slice().reverse().map((s) => el('th', '', s[2]))); tb.append(hr);
  for (const d of [1, 3, 7, 14, 21, 30, 45, 60].filter((d) => d <= H)) {
    const r = el('tr'); r.append(el('td', 'n', d), ...series.slice().reverse().map((s) => el('td', 'n', pct(ans(s[1], d))))); tb.append(r);
  }
  $('kmTable').replaceChildren(tb);
}

// ------------------------------------------------------------------ outcome per inquiry
function renderOutcome(st) {
  const box = $('outcome'); box.replaceChildren();
  if (!st) { box.append(el('div', 'suppressed', suppText())); return; }
  const n = st.n, o = st.outcome;
  const bar = el('div', 'seg-row'); bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', t('outTitle'));
  const varOf = (k) => `var(--o-${k.replace('-', '')})`;
  for (const k of OUT) {
    if (!o[k]) continue; const s = el('div'); s.style.width = (o[k] / n * 100) + '%'; s.style.background = varOf(k);
    s.title = `${t('o')[k]}: ${pct(o[k] / n)}`; bar.append(s);
  }
  const list = el('div', 'olist');
  for (const k of OUT) {
    const r = el('div'); const l = el('span'); const key = el('i', 'key-box'); key.style.background = varOf(k); l.append(key, document.createTextNode(t('o')[k]));
    const v = el('span', 'num', `${pct((o[k] || 0) / n)} · ${o[k] || 0}`); v.style.color = 'var(--ink-2)'; r.append(l, v); list.append(r);
  }
  box.append(bar, list);
}

// ------------------------------------------------------------------ monthly trend (cells sliced by the month of the first sent message)
function trendMonths() {
  const end = new Date(cube.asOf); const ey = end.getUTCFullYear(), em = end.getUTCMonth();
  const n = { '3m': 3, '6m': 6, '12m': 12 }[F.period];
  let count = n;
  if (!n) {   // all time: from the first month the file has
    const first = cube.cells.map((c) => c.slice).filter((s) => /^\d{4}-\d{2}$/.test(s)).sort()[0];
    count = first ? (ey - +first.slice(0, 4)) * 12 + em - (+first.slice(5, 7) - 1) + 1 : 12;
  }
  const out = [];
  for (let i = count - 1; i >= 0; i--) { const d = new Date(Date.UTC(ey, em - i, 1)); out.push([d.getUTCFullYear(), d.getUTCMonth()]); }
  return out;
}
function renderTrend() {
  const box = $('trend'); box.replaceChildren();
  const asOf = Date.parse(cube.asOf);
  const data = trendMonths().map(([yy, mm]) => {
    const slice = `${yy}-${String(mm + 1).padStart(2, '0')}`, cell = find(query({ slice })), st = Cube.stats(cell);
    return { yy, mm, cell, st, v: st && st.p14, prov: asOf - Date.UTC(yy, mm + 1, 1) < 14 * 86400000 };
  });
  const cnt = data.length;
  const W = 640, Hh = 220, L = 40, Rm = 8, Tm = 18, B = 28, pw = W - L - Rm, ph = Hh - Tm - B, bw = Math.max(4, Math.min(24, pw / cnt - 6));
  const y = (v) => Tm + (1 - v) * ph, cx = (i) => L + (i + 0.5) * (pw / cnt);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${Hh}`, role: 'img', 'aria-label': t('trTitle') });
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append(svgEl('line', { x1: L, x2: L + pw, y1: y(v), y2: y(v), stroke: 'var(--grid)', 'stroke-width': 1 }));
    const tx = svgEl('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }); tx.textContent = Math.round(v * 100) + '%'; svg.append(tx);
  }
  const every = Math.ceil(cnt / 12), tip = el('div', 'tip'); tip.hidden = true;
  const firstShown = data.findIndex((d) => d.st);
  let lastShown = -1; data.forEach((d, i) => { if (d.st) lastShown = i; });
  data.forEach((d, i) => {
    if (i % every === 0 || i === cnt - 1) { const lab = svgEl('text', { x: cx(i), y: Hh - B + 18, 'text-anchor': 'middle' }); lab.textContent = t('months')[d.mm]; svg.append(lab); }
    if (!d.cell) return;   // no inquiries that month
    const g = svgEl('g', { tabindex: 0 });
    if (!d.st) {
      g.append(svgEl('rect', { x: cx(i) - bw / 2, y: y(0.3), width: bw, height: ph * 0.3, fill: 'var(--grid)', rx: 3 }));
      const tx = svgEl('text', { x: cx(i), y: y(0.3) - 6, 'text-anchor': 'middle' }); tx.textContent = '–'; g.append(tx);
    } else {
      const top = y(d.v), h = Tm + ph - top, r = Math.min(4, h, bw / 2), x0 = cx(i) - bw / 2, x1 = cx(i) + bw / 2;
      g.append(svgEl('path', { d: `M${x0},${Tm + ph}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x1 - r}Q${x1},${top} ${x1},${top + r}V${Tm + ph}Z`,
        fill: 'var(--s-subst)', opacity: d.prov ? 0.4 : 1 }));
      if (i === lastShown || i === firstShown) { const tx = svgEl('text', { x: cx(i), y: top - 6, 'text-anchor': 'middle', class: 't-ink' }); tx.textContent = pct(d.v); g.append(tx); }
    }
    g.append(svgEl('rect', { x: cx(i) - pw / cnt / 2, y: Tm, width: pw / cnt, height: ph, fill: 'transparent' }));
    const show = () => {
      tip.replaceChildren(el('div', '', `${t('months')[d.mm]} ${d.yy}${d.prov ? ' · ' + t('trProvisional') : ''}`));
      const r = el('div', 'row'); r.append(el('strong', '', d.st ? pct(d.v) : t('trHidden')));
      if (d.st) r.append(el('span', '', `${d.st.n} ${t('n')}`));
      tip.append(r); tip.hidden = false;
      const bwid = box.clientWidth, px = (cx(i) / W) * bwid; tip.style.top = '0px';
      tip.style.left = (px > bwid / 2 ? Math.max(0, px - tip.offsetWidth - 12) : Math.min(px + 12, bwid - tip.offsetWidth)) + 'px';
    };
    g.addEventListener('pointerenter', show); g.addEventListener('focus', show);
    g.addEventListener('pointerleave', () => { tip.hidden = true; }); g.addEventListener('blur', () => { tip.hidden = true; });
    svg.append(g);
  });
  svg.append(svgEl('line', { x1: L, x2: L + pw, y1: Tm + ph, y2: Tm + ph, stroke: 'var(--axis)', 'stroke-width': 1 }));
  box.append(svg, tip);
  const tb = el('table'); const hr = el('tr'); hr.append(el('th', '', t('month')), el('th', '', t('pct')), el('th', '', t('n'))); tb.append(hr);
  for (const d of data.filter((q) => q.cell)) {
    const r = el('tr');
    r.append(el('td', '', `${t('months')[d.mm]} ${d.yy}`), el('td', 'n', d.st ? pct(d.v) + (d.prov ? ' *' : '') : t('trHidden')), el('td', 'n', d.st ? d.st.n : '–'));
    tb.append(r);
  }
  $('trTable').replaceChildren(tb);
}

// ------------------------------------------------------------------ follow-ups (chase count)
function renderFollowups(st) {
  const box = $('followups'); box.replaceChildren();
  if (!st) { box.append(el('div', 'suppressed', suppText())); return; }
  const a = el('p', 'avg'); a.append(el('strong', '', fmt1(st.chaseAvg)), document.createTextNode(' ' + t('fuAvg'))); box.append(a);
  const bars = el('div', 'bars'); const mx = Math.max(1, ...st.chase);
  st.chase.forEach((n, k) => {
    const row = el('div', 'bar'); row.append(el('div', 'name', t('fuLabels')[k]));
    const tr = el('div', 'track'); const f = el('div', 'fill'); f.style.width = `calc((100% - 70px) * ${n / mx})`;
    tr.append(f, el('span', 'val', `${pct(n / st.n)} · ${n}`)); row.append(tr); bars.append(row);
  });
  box.append(bars);
}

// ------------------------------------------------------------------ breakdowns (hidden cells come hidden from the file)
function hiddenRow(name) {
  const row = el('div', 'bar hidden'); row.append(el('div', 'name', name));
  const tr = el('div', 'track'); tr.append(el('div', 'fill'), el('span', 'val', t('brHidden'))); row.append(tr); return row;
}
function renderBreakdown(st) {
  const box = $('breakdown'); box.replaceChildren();
  const by = F.by;
  $('brQ').textContent = t(by === 'rep' ? 'brQRep' : 'brQ');
  $('posNote').hidden = !(by === 'position' || by === 'rep');
  if (by === 'rep') {   // answered by: from the selected cell
    if (!st) { box.append(el('div', 'suppressed', suppText())); return; }
    const groups = cube.labels.position.map((name, i) => ({ name, a: st.answeredBy[i] })).filter((g) => g.a && g.a.n > 0);
    const mx = Math.max(1, ...groups.map((g) => g.a.n));
    for (const g of groups) {
      const row = el('div', 'bar'); row.append(el('div', 'name', g.name));
      const tr = el('div', 'track'); const f = el('div', 'fill'); f.style.width = `calc((100% - 170px) * ${g.a.n / mx})`;
      tr.append(f, el('span', 'val', t('brRepVal')(g.a.n, pct(g.a.helpful / g.a.n)))); row.append(tr); box.append(row);
    }
    return;
  }
  const groups = cube.labels[by].map((_, i) => {
    const cell = find(query({ [by]: i }));
    return { name: labelOf(by, i), cell, s: Cube.stats(cell) };
  }).filter((g) => g.cell);
  const max = Math.max(1, ...groups.filter((g) => g.s && g.s.med !== null).map((g) => g.s.med));
  for (const g of groups) {
    if (!g.s) { box.append(hiddenRow(g.name)); continue; }
    const row = el('div', 'bar'); row.append(el('div', 'name', g.name));
    const tr = el('div', 'track'); const f = el('div', 'fill'), med = g.s.med;
    f.style.width = med === null ? '100%' : `calc((100% - 150px) * ${med / max})`; if (med === null) f.style.opacity = 0.3;
    tr.append(f, el('span', 'val', med === null ? t('brNR')(g.s.n) : t('brVal')(fmt1(med), g.s.n))); row.append(tr); box.append(row);
  }
}

// ------------------------------------------------------------------ wiring
function fillSelect(sel, opts, val) {
  sel.replaceChildren(...opts.map(([v, label]) => { const o = el('option', '', label); o.value = v; return o; }));
  sel.value = val;
}
function setText() {
  document.documentElement.lang = lang; document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  for (const [id, k] of [['sampleText', 'sample'], ['langBtn', 'lang'], ['howLink', 'howLink'], ['eyebrow', 'eyebrow'], ['h1', 'h1'],
    ['colTitle', 'colTitle'], ['colText', 'colText'], ['lPeriod', 'period'], ['lTopic', 'topic'], ['lStage', 'stage'], ['lPos', 'pos'],
    ['lVerified', 'verified'], ['reset', 'reset'], ['kmTitle', 'kmTitle'], ['kmQ', 'kmQ'], ['kmHow', 'kmHow'], ['outTitle', 'outTitle'],
    ['outQ', 'outQ'], ['outHow', 'outHow'], ['trTitle', 'trTitle'], ['trQ', 'trQ'], ['brTitle', 'brTitle'], ['brHow', 'brHow'],
    ['fuTitle', 'fuTitle'], ['fuQ', 'fuQ'], ['fuHow', 'fuHow'], ['posNote', 'posNote']]) $(id).textContent = t(k);
  $('filters').setAttribute('aria-label', lang === 'he' ? 'מסננים' : 'Filters');
  $('lede').textContent = t('lede') + (SUPP && (SUPP.minInquiries > 1 || SUPP.minMembers > 1) ? t('ledeSupp')(SUPP.minInquiries, SUPP.minMembers) : '');
  $('trHow').textContent = t('trHow')(SUPP ? SUPP.minInquiries : 10, SUPP ? SUPP.minMembers : 5);
  document.querySelectorAll('.howS').forEach((e) => { e.textContent = t('how'); });
  document.querySelectorAll('.tblS').forEach((e) => { e.textContent = t('tbl'); });
  const [b1, b2, b3, b4] = $('brSeg').children; b1.textContent = t('byTopic'); b2.textContent = t('byPos'); b3.textContent = t('byRep'); b4.textContent = t('byStage');
  const [u1, u2] = $('unitSeg').children; u1.textContent = t('unitCal'); u2.textContent = t('unitWork');
  const ft = $('footer'); ft.replaceChildren(...t('footer').map((p) => el('p', '', p)));
  const st = $('stamp'); st.replaceChildren();
  if (cube && cube.format === Cube.FORMAT) {
    const fmtD = (s) => { const d = new Date(s.length === 10 ? s + 'T00:00:00Z' : s); return isNaN(d) ? s : d.toLocaleDateString(lang === 'he' ? 'he-IL' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); };
    const part = (a, b, title) => { const s = el('span', '', a); if (b) { const x = el('b', '', b); if (title) x.title = title; s.append(x); } st.append(s); };
    if (cube.asOf) part(t('stampAsOf'), fmtD(cube.asOf));
    part(t('stampDaily'));
    if (cube.seal && cube.seal.day) {
      const s = el('span', '', t('stampSeal')); s.append(el('b', '', fmtD(cube.seal.day)));
      if (cube.seal.hash) { s.append(' '); const c = el('code', '', String(cube.seal.hash).slice(0, 16) + '…'); c.title = cube.seal.hash; c.dir = 'ltr'; s.append(c); }
      st.append(s);
    }
    if (cube.definitions) part(t('stampDefs'), fmtD(cube.definitions));
    const a = el('a', '', t('download')); a.href = 'data/cube.json'; a.download = `ima-cube-${cube.asOf ? cube.asOf.slice(0, 10) : 'latest'}.json`; st.append(a);
  }
  if (!find) return;
  fillSelect($('fPeriod'), [['3m', t('p3')], ['6m', t('p6')], ['12m', t('p12')], ['all', t('allTime')]], F.period);
  fillSelect($('fTopic'), [['all', t('all')], ...cube.labels.topic.map((_, i) => [String(i), labelOf('topic', i)])], F.topic);
  fillSelect($('fStage'), [['all', t('all')], ...cube.labels.stage.map((_, i) => [String(i), labelOf('stage', i)])], F.stage);
  fillSelect($('fPos'), [['all', t('all')], ...cube.labels.position.map((_, i) => [String(i), labelOf('position', i)])], F.position);
  $('fVerified').checked = F.verified;
}
function render() {
  if (!find) return;
  const st = Cube.stats(find(query()));
  renderKpis(st); renderKm(st); renderOutcome(st); renderTrend(); renderFollowups(st); renderBreakdown(st);
}
for (const [id, k] of [['fPeriod', 'period'], ['fTopic', 'topic'], ['fStage', 'stage'], ['fPos', 'position']]) $(id).addEventListener('change', (e) => { F[k] = e.target.value; render(); });
$('fVerified').addEventListener('change', (e) => { F.verified = e.target.checked; render(); });
$('reset').addEventListener('click', () => { Object.assign(F, { period: '12m', topic: 'all', stage: 'all', position: 'all', verified: false }); setText(); render(); });
$('brSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return; F.by = b.dataset.by;
  for (const x of $('brSeg').children) x.setAttribute('aria-pressed', String(x === b)); renderBreakdown(Cube.stats(find(query())));
});
$('unitSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return; F.unit = b.dataset.unit;
  for (const x of $('unitSeg').children) x.setAttribute('aria-pressed', String(x === b)); renderKm(Cube.stats(find(query())));
});
$('langBtn').addEventListener('click', () => { lang = lang === 'he' ? 'en' : 'he'; try { localStorage.setItem('dash-lang', lang); } catch (e) { /* not kept */ } setText(); render(); });

async function load() {
  try {
    const r = await fetch('data/cube.json', { cache: 'no-cache' });
    if (r.ok) cube = await r.json();
  } catch (e) { cube = null; }   // missing or unreadable file: "collecting data"
  const ok = Cube.usable(cube) && cube.labels && ['topic', 'stage', 'position'].every((k) => Array.isArray(cube.labels[k]));
  if (cube && cube.format === Cube.FORMAT) { SUPP = cube.suppression || null; H = cube.horizon || 60; }
  $('sampleBanner').hidden = !(cube && cube.sample === true);
  if (ok) {
    find = Cube.index(cube);
    if (!find(query())) {   // default view absent: start from the widest slice that has data
      const s = ['12m', 'all', '6m', '3m'].find((p) => find(query({ slice: p }))); if (s) F.period = s;
    }
  }
  $('dash').hidden = !ok; $('collecting').hidden = ok;
  setText(); render();
}
setText();
load();
