# Tab Tracker — build contract

Daily distribution and collection of student tablets, with in-app notifications for tablets
not returned by the campus cutoff. Branch: `feat/tab-tracker`.

## Decisions (from the user, 2026-12-10)

- Each tablet is **permanently assigned** to one student (device register keyed by asset tag).
  The daily issue/collect is a one-click tick; device details come from the assignment.
- **One cycle per IST calendar day.** Each campus has a cutoff time (`HH:MM`, IST, default `21:00`).
  A tablet issued on day D and not collected by D + cutoff is **overdue** and raises an alert.
  Logs from earlier days that are still open are overdue too.
- Operators: **TEACHER** (only students in `req.user.batchIds`) and **ADMIN** (everyone). No new role.
  LIBRARIAN and STUDENT get nothing (routes mount after `blockLibrarian`; use `requireRole('ADMIN','TEACHER')`).
- Alert recipients: the batch's **class teacher** (`Batch.classTeacherId`), the campus **principal**
  (`Campus.principalUserId`, any active ADMIN/TEACHER user), and **every active ADMIN**.
- **No email.** Alerts are in-app notifications (bell in the navbar). **No scheduler**: the overdue
  sweep runs lazily when staff load notifications or the tracker (throttled).
- Day Scholar flag lives on the Student record; editable on the student profile and in bulk from the tracker.
  "No tablet" is **derived**: a non-day-scholar student with no active tablet assigned.
- Marking a student Day Scholar unassigns their tablet (if any) — refused while they have an open (uncollected) log.

## Project rules that apply (do not break)

- Soft delete only (tablets: `isActive=false`; never delete Student). TabLog "undo issue" is the one hard delete allowed (it removes a same-day mis-click, and is audited).
- Every write validated; role and batch scope checked server-side on every request.
- Client never calls `api` from components — only through hooks in `client/src/hooks/`.
- `logAudit(req, action, entity, entityId, description)` from `server/utils/audit.js` on every write.
- Responses through `server/views/response.js` (`ok`, `created`, `badRequest`, `forbidden`, `notFound`), wrapped as `{ success, message, data }`.
- Models: Mongoose in `server/models/schemas.js`, pinned `collection` names, `normalize()` lean output to `{ id, ... }`.
- `autoIndex` is off in production — add every new index to `server/scripts/tab-indexes.js` (do **not** run it against prod).
- IST date maths: reuse `istDate` / `IST_OFFSET_MS` style from `server/services/fineService.js` (fixed +05:30, no DST).

## Data model (server/models/schemas.js)

```js
// Student — add:
isDayScholar: { type: Boolean, default: false },

// Batch — add:
classTeacherId: { type: ObjectId, ref: 'User', default: null },

// Campus — add:
tabCutoffTime:   { type: String, default: '21:00' },          // 'HH:MM' 24h IST
principalUserId: { type: ObjectId, ref: 'User', default: null },

// Tablet  (collection 'Tablet')
assetTag:     { type: String, required: true, trim: true, uppercase: true }, // unique among all tablets
serialNumber: { type: String, default: '' },
model:        { type: String, default: '' },
notes:        { type: String, default: '' },
studentId:    { type: ObjectId, ref: 'Student', default: null },
isActive:     { type: Boolean, default: true },
timestamps
indexes: { assetTag: 1 } unique;
         { studentId: 1 } unique, partialFilterExpression: { studentId: { $type: 'objectId' } }

// TabLog  (collection 'TabLog') — one per student per IST day
studentId:   ObjectId ref Student, required
tabletId:    ObjectId ref Tablet,  required
assetTag:    String (snapshot at issue)
batchId:     ObjectId ref Batch,   required (snapshot)
campusId:    ObjectId ref Campus,  default null (snapshot from batch)
date:        String 'YYYY-MM-DD' (IST day of issue), required
status:      'ISSUED' | 'COLLECTED', default 'ISSUED'
issuedAt:    Date, issuedBy: { id: String, name: String }
collectedAt: Date|null, collectedBy: { id, name } | null
alertedAt:   Date|null      // set once the overdue alert went out
alertClaim:  String|null    // sweep claim token (see sweep)
timestamps
indexes: { studentId: 1, date: 1 } unique;
         { status: 1, alertedAt: 1 };
         { batchId: 1, date: 1 };
         { tabletId: 1, status: 1 }

// Notification  (collection 'Notification')
userId:    ObjectId ref User, required   // recipient
type:      String, required              // 'TAB_UNRETURNED'
title:     String, required
body:      String, default ''
link:      String, default ''            // client route, e.g. '/tabs?batchId=..&filter=PENDING'
meta:      Mixed, default {}             // TAB_UNRETURNED: { batchId, batchName, campusId, date, students: [{ id, fullName, regNumber, assetTag }] }
dedupeKey: String, required              // TAB_UNRETURNED: `tab:${batchId}:${date}`
readAt:    Date|null
timestamps
indexes: { userId: 1, dedupeKey: 1 } unique; { userId: 1, readAt: 1, createdAt: -1 }
```

Export `Tablet`, `TabLog`, `Notification` from schemas.js.

## Overdue rule (server/services/tabService.js — pure helpers, unit-tested)

- `todayIST(now)` → 'YYYY-MM-DD'.
- `cutoffInstant(date, 'HH:MM')` → `Date` = IST midnight of `date` + HH:MM.
- `isOverdue(log, cutoffTime, now)` → `log.status === 'ISSUED' && now >= cutoffInstant(log.date, cutoffTime)`.
  (A log from an earlier day is therefore always overdue once its own cutoff has passed.)
- Campus missing / batch without a campus → cutoff `'21:00'`.
- Valid cutoff: `/^([01]\d|2[0-3]):[0-5]\d$/`.

## Alert sweep (server/services/tabAlertService.js)

`sweep(now = new Date())`:
1. In-memory throttle: return early if the last sweep on this instance started < 60 s ago.
2. Candidates: `TabLog.find({ status: 'ISSUED', alertedAt: null })`. Load their campuses; keep those overdue.
3. Claim atomically: `updateMany({ _id: {$in: overdueIds}, alertedAt: null }, { $set: { alertedAt: now, alertClaim: token } })`,
   then `find({ alertClaim: token })` — only those are ours (another instance may have claimed some).
4. Group claimed logs by `(batchId, date)`. Recipients per group: batch.classTeacherId, campus.principalUserId, all ADMINs —
   only users with `isActive: true`, de-duplicated.
5. Per recipient, upsert on `{ userId, dedupeKey }`:
   `$setOnInsert { type, link, createdAt-from-timestamps }`, `$addToSet { 'meta.students': { $each: [...] } }`,
   `$set { readAt: null, title, 'meta.batchId', 'meta.batchName', 'meta.campusId', 'meta.date' }`.
   After the upsert, set `body` from the final student count, e.g.
   `"3 tablets not returned by 21:00 — Batch A, 10 Dec 2026"`. Title: `"Tablets not returned — <Batch name>"`.
   `link`: `/tabs?batchId=<batchId>&filter=PENDING`.
6. Wrap in try/catch: a failed sweep must never fail the request that triggered it (log `console.error`).

Callers: `GET /api/notifications`, `GET /api/notifications/unread-count`, `GET /api/tabs/overview` — `await sweep()` before reading.

## API — tracker (`server/routes/tabs.js`, mounted `app.use('/api/tabs', ...)` after `blockLibrarian`)

All routes: `verifyToken, requireRole('ADMIN','TEACHER')`. TEACHER scope = `req.user.batchIds` (strings).
A student outside scope → 403 for single-target routes; in bulk routes it is reported in `skipped` with reason `'Not in your batches'`.
Only active students (`isActive: true`) in active batches.

### GET /api/tabs/overview?batchId=&campusId=&date=
- `date` defaults to today (IST); must be `YYYY-MM-DD`, not in the future. Past dates are view-only on the client.
- `batchId` optional (teacher: must be one of theirs, else 403). `campusId` optional (admin filter).
- Response `data`:
```ts
{
  date: string; today: string;
  scope: {
    batches:  { id: string; name: string; campusId: string | null }[];   // batches the caller may view
    campuses: { id: string; name: string; code: string; tabCutoffTime: string }[];
  };
  counts: {
    total: number;        // active students in scope
    eligible: number;     // not day scholar AND has a tablet
    issued: number;       // logs for `date` (ISSUED or COLLECTED)
    collected: number;    // logs for `date` with status COLLECTED
    pending: number;      // ALL open logs (any date) among students in scope
    overdue: number;      // open logs that are overdue now
    dayScholars: number;
    noTab: number;        // not day scholar, no active tablet
  };
  students: TabStudentRow[];   // sorted by batch name, then regNumber
}
type TabCategory = 'DAY_SCHOLAR' | 'NO_TAB' | 'NOT_ISSUED' | 'ISSUED' | 'COLLECTED';
interface TabLogView {
  id: string; date: string; status: 'ISSUED' | 'COLLECTED'; assetTag: string;
  issuedAt: string; issuedBy: { id: string; name: string };
  collectedAt: string | null; collectedBy: { id: string; name: string } | null;
  overdue: boolean; alertedAt: string | null;
}
interface TabStudentRow {
  id: string; fullName: string; regNumber: string; photo: string | null;
  batchId: string; batchName: string; campusId: string | null; cutoffTime: string;
  isDayScholar: boolean;
  tablet: { id: string; assetTag: string; serialNumber: string; model: string } | null;
  dayLog: TabLogView | null;    // the log for `date`
  openLog: TabLogView | null;   // the student's open (ISSUED) log, any date — at most one
  category: TabCategory;
}
```
- Category order of precedence: `openLog` → `ISSUED`; else `dayLog?.status === 'COLLECTED'` → `COLLECTED`;
  else day scholar → `DAY_SCHOLAR`; else no tablet → `NO_TAB`; else `NOT_ISSUED`.
  (A day scholar with a leftover open log still shows as ISSUED so it can be collected.)

### POST /api/tabs/issue  `{ studentIds: string[] }` (1..500)
Issues today's tablet to each. Per student, skip with a reason when: not found/inactive, not in scope,
day scholar, no tablet, already has an open log (`'Previous tablet not collected yet'`), already issued today.
Response: `{ issued: TabLogView[] with studentId, skipped: { studentId, fullName?, reason }[] }`.
Unique-index duplicate (race) → treat as skipped `'Already issued today'`. One audit entry per call
(`logAudit(req, 'TAB_ISSUE', 'TabLog', '', 'Issued N tablets: <assetTags...>')` — truncate long lists).

### POST /api/tabs/collect  `{ studentIds: string[] }` (1..500)
Collects each student's open log (any date). Skip reasons: not in scope, `'No tablet out'`.
Use a conditional update `{ _id, status: 'ISSUED' }` so a double click can't double-collect.
Response: `{ collected: TabLogView[] with studentId, skipped: [...] }`. Audit `TAB_COLLECT`.

### POST /api/tabs/logs/:id/undo  `{ action: 'issue' | 'collect' }`
- `issue`: only if `status === 'ISSUED'` and `date === today` → delete the log.
- `collect`: only if `status === 'COLLECTED'` and the log's `date === today` and the student has no other open log → back to ISSUED, clear collectedAt/By (keep alertedAt as is).
- Scope check against the log's student. Audit `TAB_UNDO_ISSUE` / `TAB_UNDO_COLLECT`. Returns the updated log (or `{ deleted: true }`).

### PATCH /api/tabs/students/day-scholar  `{ studentIds: string[], isDayScholar: boolean }`
Bulk set. When setting `true`: skip students with an open log (`'Collect their tablet first'`); unassign their tablet
(`Tablet.studentId = null`) and report it. Response `{ updated: string[], unassignedTablets: string[] (assetTags), skipped: [...] }`. Audit.

### GET /api/tabs/students/:id
Profile card data: `{ isDayScholar, tablet | null, logs: TabLogView[] (last 30, newest first), cutoffTime }`. Scope-checked (TEACHER), 404 if missing.

### Tablets register
- `GET /api/tabs/tablets?q=&status=assigned|unassigned|inactive|all&batchId=` → `{ id, assetTag, serialNumber, model, notes, isActive, student: { id, fullName, regNumber, batchId, batchName } | null, openLog: boolean }[]`.
  TEACHER sees tablets that are unassigned **or** assigned to a student in their batches.
- `POST /api/tabs/tablets` `{ assetTag, serialNumber?, model?, notes?, studentId? }` → 201. assetTag 1–40 chars, `[A-Z0-9-_/ ]`, unique (409-ish → `badRequest('Asset tag already exists')`).
  If `studentId`: must be in scope, active, not a day scholar, and must not already have a tablet (`'Student already has tablet X'`).
- `PATCH /api/tabs/tablets/:id` `{ serialNumber?, model?, notes?, isActive?, studentId?: string | null }`
  - Assign/reassign/unassign refused while the tablet has an open log (`'Tablet is out — collect it first'`).
  - TEACHER: must have scope over the current holder (if any) and the new student (if any).
  - Deactivating (`isActive: false`) also unassigns.
  - Text fields ≤ 100 chars.
- Audit every create/update with the asset tag and student name.

## API — notifications (`server/routes/notifications.js`, mounted `app.use('/api/notifications', ...)` after `blockLibrarian`)

All: `verifyToken, requireRole('ADMIN','TEACHER')`, always scoped to `userId = req.user.id`.
- `GET /api/notifications?limit=30` (max 100) → `{ items: NotificationView[], unreadCount: number }`, newest first (sort by `updatedAt` desc).
- `GET /api/notifications/unread-count` → `{ count: number }`
- `POST /api/notifications/:id/read` → updated item (404 if not the caller's)
- `POST /api/notifications/read-all` → `{ updated: number }`
```ts
interface NotificationView {
  id: string; type: string; title: string; body: string; link: string;
  meta: { batchId?: string; batchName?: string; campusId?: string; date?: string;
          students?: { id: string; fullName: string; regNumber: string; assetTag: string }[] };
  readAt: string | null; createdAt: string; updatedAt: string;
}
```

## API — settings (extend existing admin endpoints)

- `PATCH /api/admin/batches/:id` accepts `classTeacherId: string | null`. Must be an active TEACHER whose `batchIds`
  include this batch (`'Class teacher must be a teacher assigned to this batch'`). `GET /api/admin/batches` returns `classTeacherId` and `classTeacherName`.
- `PATCH /api/admin/campuses/:id` accepts `tabCutoffTime` (validated HH:MM) and `principalUserId: string | null` (active ADMIN or TEACHER).
  `GET /api/admin/campuses` returns both plus `principalName`.
- `GET /api/admin/staff` already lists users — the client uses it for the pickers.

## Client

Hooks (only place that calls `api`):
- `client/src/hooks/useTabs.ts` — `fetchOverview`, `issue`, `collect`, `undo`, `setDayScholar`, `fetchStudentTab`,
  `fetchTablets`, `createTablet`, `updateTablet`; export the TS types above.
- `client/src/hooks/useNotifications.ts` — `fetchList`, `fetchUnreadCount`, `markRead`, `markAllRead`.
- Extend the existing batch/campus hooks for `classTeacherId`, `tabCutoffTime`, `principalUserId`.

Pages / components (Tailwind, match existing look incl. dark mode; usable on a tablet/phone):
- `client/src/pages/tabs/TabTracker.tsx` at `/tabs` (ADMIN, TEACHER):
  - Header: date (defaults today; past dates read-only), batch selector (and campus for admin), cutoff time shown.
  - Stat cards: Issued today, Collected today, Pending return, Overdue (red), Day scholars / No tab.
  - **Mode toggle: Distribution | Collection.** Distribution: row action "Issue" on NOT_ISSUED rows, bulk "Issue all eligible" / "Issue selected".
    Collection: row action "Collect" on ISSUED rows, bulk "Collect selected" / "Collect all pending".
  - **Filter pills: All · Issued · Collected · Pending return · Day scholars / No tab** (+ counts). URL params `batchId`, `filter`, `date` (so notification links land correctly).
  - Search by name / reg number. Row: photo/initials, name, reg no, batch, asset tag, issued/collected times + by whom,
    overdue badge, undo link for same-day actions. NO_TAB rows: "Assign tablet" inline (type asset tag → create-or-assign).
  - Bulk select → "Mark day scholar" / "Remove day scholar". Show `skipped` reasons from bulk results in a toast/panel.
- `client/src/pages/tabs/Tablets.tsx` at `/tabs/devices`: device register — list/search/filter, add, edit, assign/unassign, deactivate.
- `client/src/components/NotificationBell.tsx` in `Navbar.tsx` for ADMIN/TEACHER: polls unread count every 60 s
  (and on window focus), dropdown with list, expandable student list per alert, mark read, mark all read, click → `link`.
- `StudentDetail.tsx`: "Tablet" card for ADMIN/TEACHER — day scholar toggle, assigned tablet, last 30 logs.
- `Sidebar.tsx`: under Tools, "Tab Tracker" (`/tabs`) and "Tablets" (`/tabs/devices`) for ADMIN/TEACHER.
- `admin/Batches.tsx`: Class teacher picker (teachers assigned to that batch). `admin/Campuses.tsx`: tablet cutoff time + principal picker.
- Router: lazy routes in `client/src/router/*`.

## Index script

`server/scripts/tab-indexes.js` — `syncIndexes()` for `Tablet`, `TabLog`, `Notification` only; refuses to run unless
`DATABASE_URL` is explicitly set in the shell (dotenv would otherwise load the prod URL from server/.env).

---

## Revision 2 (2026-12-11): issue-only, no device register

User decision: **no tablet is assigned to anyone and no device ID is recorded.** Staff just tap Issue / Collect.
The Tablets register is removed. A manual **"No tablet"** flag replaces the derived "no tablet assigned" state.

### Data model
- `Student.noTablet: { type: Boolean, default: false }` (new). `isDayScholar` unchanged.
- `TabLog.tabletId` → no longer required (`default: null`); `TabLog.assetTag` → `default: ''`. New logs set neither.
  Old logs keep their values. Indexes unchanged.
- The `Tablet` collection and schema stay (existing data is kept; nothing reads or writes it any more). No data is deleted.

### Eligibility and categories
- Eligible to issue = active student in an active batch, in scope, `!isDayScholar && !noTablet`, no open log, not already issued today.
- Category precedence: `openLog` → `ISSUED`; `dayLog.status === 'COLLECTED'` → `COLLECTED`; `isDayScholar` → `DAY_SCHOLAR`;
  `noTablet` → `NO_TAB`; else `NOT_ISSUED`.
- `counts.eligible` = students with `!isDayScholar && !noTablet`; `counts.dayScholars` / `counts.noTab` = rows whose category is `DAY_SCHOLAR` / `NO_TAB`.
- Issue skip reasons: 'Student not found', 'Not in your batches', 'Day scholar', 'Marked as no tablet', 'Previous tablet not collected yet', 'Already issued today'.

### API changes
- `TabStudentRow`: remove `tablet`; add `noTablet: boolean`.
- `TabLogView`: `assetTag` remains in the type but is `''` for new logs (client must not rely on it).
- `POST /api/tabs/issue`: no tablet lookup; log stores no tabletId/assetTag. Audit: `Issued N tablets: <student names…>` (truncate long lists).
- `PATCH /api/tabs/students/day-scholar` is **replaced** by `PATCH /api/tabs/students/flags`
  `{ studentIds: string[] (1..500), isDayScholar?: boolean, noTablet?: boolean }` (at least one flag).
  Setting either flag to `true` is skipped for a student with an open log (`'Collect their tablet first'`).
  Response `{ updated: string[], skipped: { studentId, fullName?, reason }[] }`. Audit `TAB_FLAGS`.
- `GET /api/tabs/students/:id` → `{ isDayScholar, noTablet, logs: TabLogView[] (last 30), cutoffTime }` (no `tablet`).
- **Removed:** `GET/POST /api/tabs/tablets`, `PATCH /api/tabs/tablets/:id`.
- Notifications: `meta.students[].assetTag` is `''` for new alerts; body/title unchanged.

### Client changes
- Remove `pages/tabs/Tablets.tsx`, its route `/tabs/devices`, the sidebar "Tablets" link, the inline "Assign tablet",
  the asset-tag column, and tablet functions/types in `useTabs.ts` (`fetchTablets`, `createTablet`, `updateTablet`, `TabletRow`…).
- `useTabs.setFlags(studentIds, { isDayScholar?, noTablet? })` (chunked at 500 like the others) replaces `setDayScholar`.
- Tracker bulk actions: Mark / remove Day scholar, Mark / remove No tablet. Rows show a "No tablet" badge.
- `StudentTabletCard`: Day scholar + No tablet toggles and the log history; no assigned-tablet section.
- `NotificationBell`: show the asset tag only when non-empty.

### Revision 2b (2026-12-11): campus-wide scope for teachers in the Tab Tracker
User decision: in the Tab Tracker (`/api/tabs/*` only), a TEACHER may see **and act on** (issue, collect, undo, flags,
student tab card) every active student in an active batch on **their campus** — i.e. any batch whose `campusId` equals the
`campusId` of one of the teacher's assigned batches (`req.user.batchIds`, read fresh from the DB by verifyToken).
A teacher's own batches that have no campus (`campusId: null`) stay in scope individually. ADMIN unchanged (everything).
- Compute the scope once per request (e.g. `tabScope(req)` → Set of batch ids), and use it everywhere tabController used
  `canSeeBatch` / `teacherBatches`. Out-of-scope behaviour is unchanged (403 for single targets, `'Not in your campus'`
  in bulk `skipped`).
- `overview.scope.batches` therefore lists every batch on the teacher's campus(es), so the batch selector shows them all.
- Everything outside `/api/tabs` (student pages, CE, tests, notifications recipients) keeps the existing batch scope.

### Revision 3 (2026-12-21): no overdue, 11 PM entry lock
User decisions:
- **Overdue is removed entirely.** No overdue status, badge, card, report status or bell alerts. The lazy sweep
  (`tabAlertService`) is deleted; nothing creates `TAB_UNRETURNED` notifications any more. A tablet that is out just
  stays issued until collected. `Campus.tabCutoffTime` is no longer read or edited (the field stays in the schema).
  `TabLog.alertedAt` / `alertClaim*` stay in old data but are unused. `TabLogView` loses `overdue` and `alertedAt`;
  rows and `GET /students/:id` lose `cutoffTime`; `counts` loses `overdue`; `scope.campuses` loses `tabCutoffTime`.
- **11 PM lock:** from 23:00 IST until midnight a TEACHER cannot issue, collect or undo (403 'Tablet entries are closed
  after 11 PM…'). ADMIN is not locked. Day scholar / no tablet flags are not entries and stay editable.
  `GET /overview` returns `entriesClosed` (true for a teacher during the lock).
- Tablets that were overdue at the change were marked collected once in production (audited as a system cleanup).
