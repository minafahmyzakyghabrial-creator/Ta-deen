---
name: portal-ui-comment-sweep
description: Takes a single UI comment / defect reported on one form of a web portal (e.g. "Mobile number field accepts letters", "Date picker label misaligned in Arabic", "Required asterisk missing on Email") and checks EVERY form in the live portal, in both Arabic and English, to find everywhere else the same issue occurs, then produces a branded Link Development Excel log with per-form status and screenshot evidence. Use this skill whenever the user wants to check, sweep, propagate, replicate, or "apply" a UI comment, QA comment, review comment, bug, or defect across all forms, pages, services, or screens of a portal/website — even if they phrase it as "does this happen anywhere else?", "check this on all the forms", "is this issue in the other services too?", or paste a comment plus a portal URL.
---

# Portal UI Comment Sweep

A reviewer found one UI issue on one form. The question this skill answers is: **where else in the portal does the same issue exist?** Portals built by the same team reuse components, so one defect usually means many. Finding them all at once saves a round of rework and a round of retesting.

The output is an Excel log (one row per form × language) that a developer or PM can act on directly, plus a short summary in chat.

## Prerequisites

This skill drives a real browser through the **Playwright MCP server** (tools named like `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_take_screenshot`). If those tools aren't available, stop and tell the user to run this once, then restart Claude Code:

```
claude mcp add playwright -- npx @playwright/mcp@latest
```

The Excel log is built with the bundled Node script. On first use, install its dependency:

```
cd <this-skill-dir>/scripts && npm install
```

## Step 1 — Collect inputs

Get these from the user (ask only for what's missing):

| Input | Why it matters |
|---|---|
| The UI comment text (and its severity, if known) | It's what you're checking for |
| Where it was originally found (form name / URL) | You reproduce it there first to learn what the defect looks like |
| Portal URL and environment | Prefer a test/UAT environment — see "Safety" below |
| Login method | If SSO/OTP/UAE Pass etc., ask the user to log in themselves in the opened browser, then continue |
| Scope | Entire site (all services) or one specific service. Ask for every comment; see "Scope: ask per comment" |
| Screenshot of the original issue (optional) | Helps you match the defect visually |

### Scope: ask per comment

Every comment has its own scope. Unless the user already said it for **this** comment, ask before Step 3:

> Should comment <id> be checked on the **entire site (all services)** or on **one specific service**? If one service, which one?

- Ask again for each new comment, even in the same session. A scope given for one comment doesn't carry over to the next.
- If the user names a service, sweep only that service. Match it to the exact title in the services list (see "Services list" below) and confirm the match if it's ambiguous.
- If the user says entire site, sweep every service in the services list.
- If no answer arrives within about 1 minute (see "Waiting for the user"), default to **only the service where the comment was found**. Log the question in `pending-decisions.md` and offer the full-site sweep in the final report.
- Record the scope in `findings.json` as `"scope": "all services"` or `"scope": "<service title>"`.

### Services list

The full list of services comes from the portal's **New request** button (طلب جديد):

1. Open `https://platform-test.taadeen.dev/MiningPortal/Requests?Status_Filter=0` (the requests list, all statuses).
2. Click **New request / طلب جديد**. The dialog or page that opens lists every service the user can apply for.
3. Record each service's title (AR and EN) and the URL it opens. This list is the inventory for an "entire site" sweep and the reference for matching a named service.

This URL is for the TEST environment. For another environment, use the same `/MiningPortal/Requests?Status_Filter=0` path on that environment's host, as set in `src/config/environments.ts`. If the button is missing or the list is empty (for example, the user's account isn't eligible), raise the Windows alert and ask the user. Don't guess services from the URL.

### Where files go (project folders)

Use this project's existing folders so `.gitignore` keeps every run artefact out of git. Don't create new top-level folders at the repo root.

| What | Folder | Git |
|---|---|---|
| Run output: Excel log, `findings.json`, `progress.json`, `pending-decisions.md`, screenshots | `reports/ui-comment-sweep/…` (see below) | ignored (`reports/`) |
| Generated KML for location steps | `test-data/kml/generated/ui-comment-<id>/` | ignored (`test-data/kml/generated/`) |
| Dummy upload file | reuse `test-data/attachments/sample.pdf`; don't make copies | tracked, read-only |
| Saved browser login state, if you save one | `.auth/` | ignored (`.auth/`) |
| Credentials | `.env` (never print or copy them into run files) | ignored (`.env`) |
| The skill's own `npm install` | `<this-skill-dir>/scripts/node_modules/` | ignored (`node_modules/`) |

Never `git add` anything from these run folders. Before finishing, run `git status --short` and confirm the sweep added no untracked files. If it did, move them into the folders above; don't edit `.gitignore` without asking the user.

### Run folder and timing

Group results first by comment, then by service, then by run time, under `reports/ui-comment-sweep/`:

```
reports/ui-comment-sweep/
  UI-Comment-<id>/                     one folder per comment, e.g. UI-Comment-31
    <Service name as shown in the portal>/   e.g. طلب تجديد رخصة إستكشاف
      <YYYY-MM-DD_HHmm>/               start time of this run (local time)
        UI-Comment-Sweep_comment-<id>_<service name>_<YYYY-MM-DD_HHmm>.xlsx
        findings.json
        progress.json                  resume state (see "Interruptions")
        pending-decisions.md           questions waiting for the user
        screenshots/
```

KML files don't go in the run folder; they go in `test-data/kml/generated/ui-comment-<id>/` (see "Location / coordinates steps"). Record the KML path in `progress.json`.

- **Comment folder:** create `reports/ui-comment-sweep/UI-Comment-<id>` the first time a comment is swept. Reuse it for every later service and run of the same comment. If an older `UI-Comment-<id>` folder exists at the repo root, move it under `reports/ui-comment-sweep/` before starting (tell the user), so all runs of a comment stay together.
- **Service folder:** name it with the service title exactly as the portal shows it (page heading, breadcrumb or services catalogue), not the URL code. Don't use names like `LicenseTypeId=3` or `exploration-license-type-3`. Use the Arabic title, since Arabic runs first. Drop only characters Windows forbids in names (`\ / : * ? " < > |`). If a folder for that service already exists under the comment, even under an English name the user chose, reuse it rather than creating a second one.
- Write `service` in `findings.json` with the same portal title, plus the URL in brackets for traceability.

If a run covers several services, write one service folder and one Excel file per service. Don't mix services in one log. A run that resumes after an interruption keeps its original folder and start time.

As soon as the run starts, record `started_at` (ISO local time with offset) in `findings.json`. Record every pause as `{"from", "to", "reason"}` in `pauses`, and set `finished_at` when the final log is built. The Excel Summary sheet shows the cycle time from these fields.

## Step 2 — Turn the comment into a checkable rule

A free-text comment like "phone field accepts letters" is ambiguous until you define it. Write down, before touching other forms:

- **Target element**: which kind of element the comment is about (e.g. "any mobile/phone number input", "every required field's label", "the page's primary Submit button", "date pickers").
- **How to recognise that element on another form**: label text in EN *and* AR (e.g. "Mobile Number / رقم الجوال / رقم الهاتف"), input type, placeholder, position.
- **Test action**: what you do to check it (just look; type `abc123` and blur; switch language and look at alignment; leave empty and click Next; resize to mobile width; …).
- **Defect condition**: what you'd observe if the issue is present.
- **Pass condition**: what you'd observe if it's fine.

Then **reproduce the issue on the original form** in the language it was reported in. This calibrates you: if you can't reproduce it, tell the user before sweeping (it may already be fixed, or the comment may need clarification). Show the user the rule in 3–5 lines and continue unless it's clearly off — don't make them approve trivial things.

## Step 3 — Build the forms inventory

Find every form in the scope chosen in Step 1. For a **specific service**, the inventory is that one service's wizard: list its steps and skip the rest of this section. For the **entire site**, start from the services list (New request button, see "Services list"), then look in, roughly in this order:

1. Main navigation and sub-menus, both logged-out and logged-in
2. Service catalogue / "e-Services" / "All services" pages
3. Dashboard actions ("New request", "Apply", etc.)
4. Multi-step wizards — each step counts as part of the same form, but check the target element on every step where it appears
5. Profile / settings / contact-us / feedback / search forms (easy to forget)
6. The sitemap page or `/sitemap.xml`, if one exists

Record each form's name (EN and AR), URL/navigation path, and number of steps. If you find more than ~30 forms, or the inventory looks incomplete (e.g. services behind eligibility rules), share the list with the user and ask whether to proceed or narrow scope.

## Step 4 — Sweep each form, Arabic first

**Arabic has priority.** Sweep every form in Arabic first, end to end. When the Arabic pass is done, stop and give the user a short Arabic summary: issues found, what was blocked, and the draft request number. Update the Excel log with the Arabic rows. Then **ask whether to run the English pass**, and don't start it without a yes. If the user says no, mark the English rows **Could Not Check** with the observation "English pass skipped at user's request". If the user said up front that they want both languages, still check with them before starting English.

For every form, in the current language:

1. Navigate to the form (switch language using the portal's own language toggle, not by editing the URL, unless that's how the portal works).
2. Use `browser_snapshot` to locate elements matching the target from Step 2. Match by meaning, not only exact label text — "Mobile", "Phone", "Contact number" and "رقم الجوال" may all be the same target.
3. If no matching element exists → status **Not Applicable**.
4. Otherwise perform the test action on *each* matching element and record one of:
   - **Issue Found** — defect condition observed
   - **No Issue** — pass condition observed
   - **Could Not Check** — blocked (form needs data you can't create, eligibility restriction, error page, timeout). Say what blocked it.
5. **Keep all screenshots taken.** Never delete, overwrite or de-duplicate a screenshot, including ones that look alike or show intermediate states. Give each new shot its own file name (e.g. `03b-…`, `03c-…`). Take at least one for every **Issue Found** and every blocker (**Could Not Check**), and link each screenshot to its Results row(s). Save to `screenshots/` next to the Excel file, named `<NN>-<form-slug>-<en|ar>.png`.
6. Note anything *different* but related (e.g. the field accepts letters here but has a different max length) in Observation — reviewers value this, but don't let it change the status.

Arabic deserves real attention, not a copy of the English result: RTL mirroring, label/asterisk position, translated validation messages and number formats commonly differ between languages even when the component is shared.

### Location / coordinates steps

Mining and land portals usually have a step where the user defines a land parcel, either by uploading a file (KML/shape) or by typing coordinates into a table. Two rules apply:

- **The land must be inside Saudi Arabia.** A location outside the Kingdom is rejected for reasons unrelated to the comment, and it wastes the run. Use a pre-checked remote site so the parcel also avoids overlapping existing licences. Keep it small, about 25 km²: portals enforce a maximum area (one had `MaxArea: 100`), and an oversized parcel triggers its own error.
- **Define the whole land in one go.** Prefer the file-upload option. Generate one KML and upload it once:

  ```
  node <this-skill-dir>/scripts/make_kml.js test-data/kml/generated/ui-comment-<id>/test-land.kml --site rub-al-khali-1 --size-km 5
  ```

  The script refuses vertices outside a conservative KSA area. The polygon is **always clockwise**: the script forces that order, verifies it, and refuses to write a file otherwise. There is no counter-clockwise option. The script also prints every vertex as D/M/S. If the step only accepts typed coordinates, add all the rows first, fill every vertex in that same clockwise order, then press "view on map"/validate once. Don't validate point by point.

- **Intersecting land: retry up to 5 times.** If the map (iframe) says the land intersects or overlaps another site (e.g. "تقاطع المواقع" / intersecting), generate a new file with the next attempt number and upload it again:

  ```
  node <this-skill-dir>/scripts/make_kml.js test-data/kml/generated/ui-comment-<id>/test-land-<n>.kml --attempt <n>
  ```

  Use n = 2, 3, 4, 5, 6. Each attempt moves to a different site and shifts the polygon, so you never reuse the same land. After 5 failed retries, stop and ask the user whether to bypass the location step. List the sites you tried. Don't keep going on your own.

To test the comment on this step, deliberately introduce one fault in the typed coordinates table, e.g. an out-of-range degree or a missing vertex value. Never use a counter-clockwise KML. Trigger the error, fix the fault, and check whether the error (toast, inline, or map popup) clears without the close button. Maps are often in an iframe on another domain, so read their popups through the frame (`page.frames()`), not the main page.

### Fixed test data choices

- **Licence category Class A (فئة أ):** always choose the mineral/activity **كسر رخام** (marble crushing). Don't pick gold or any other mineral for Class A. If كسر رخام isn't in the list, record it in Observation and tell the user before choosing anything else.

### Drafts: save and resume

If the service has a draft option, create **one** request and reuse it for the whole process: the Arabic pass, the English pass, retries after errors, and resumed sessions. Only create a new request when you have to (see below).

- **Save it as a draft** (حفظ كمسودة / Save as draft) as soon as the portal allows, and again after finishing each step. Confirm the "save as draft" dialog. The user has standing approval for saving drafts; it's not a final submit.
- **Right after the first draft save on a new request, reopen the draft by its number.** Find it in the requests list (newest row), then open it with `?In_RequestId=<n>` before pressing Next. Some portals don't switch the open page to the new draft. Pressing Next then makes a second request, which fails, e.g. the renewal service said "لا يمكنك تجديد الرخصة ما دامت هناك طلبات معلقة خاصة بها" because its own draft was pending.
- Write the draft's request number (e.g. `In_RequestId=77587`) to `progress.json` and to `draft_request_id` in `findings.json` as soon as it exists.
- To continue after a session timeout, a blocker, a token reset or a new run, **reopen the same draft** from the requests list (طلباتي / My Requests, or the service's request list) or its URL. Carry on from the last saved step. Don't start over.
- To re-test a step that's already filled, undo one item (untick a box, clear a field), trigger the error, put the item back, and watch the message. Then save the draft again.

Only if the portal has no draft option, the draft can't be found or reopened, or it reopens in a broken state, create a new request and refill the earlier steps with one scripted pass. Say which route you used in the chat report and note the draft's request number in Observation so it can be found or cleaned up later.

### Interruptions

Keep `progress.json` current after every step, so any interruption can be resumed exactly. It holds: service, comment ID, current language, last completed step, draft request number, the KML attempt in use, and the results not yet written to `findings.json`. Before stopping for any reason, write the partial findings and rebuild the Excel log, so nothing is lost.

**Stopped because of token or usage limits.** Resume automatically once the limit resets, without waiting to be asked:

- Until the user confirms the exact reset time, assume the reset is at **12:00 AM local time**. Once the exact time is confirmed, write it into this section in place of 12:00 AM.
- Before you stop, schedule a one-time resume at that time, using the CronCreate tool or the `schedule` skill. The resume prompt is: "Resume the portal-ui-comment-sweep run in `<run folder>` from progress.json."
- Add the gap to `pauses` with `"reason": "token limit"`.
- On resume, reopen the saved draft and continue from the last completed step.

**Waiting for the user.** If you need an answer from the user and nothing arrives within about **1 minute**:

- Append the question to `pending-decisions.md` in the run folder. Include the time, the step/form, the exact question, the options and your default.
- Mark the affected rows **Could Not Check** with the observation "Pending user decision – see pending-decisions.md #n".
- Carry on with everything that doesn't depend on the answer.
- List the pending items in the final chat report so they can be revisited.

Don't let one open question stall the whole run.

**Windows alert.** Whenever testing halts or needs the user, raise a Windows alert so they know to check back. This covers:
- a blocking error (portal error page, endless spinner, a GIS/save failure that retries didn't fix, expired login),
- a question to the user, including each new `pending-decisions.md` entry,
- a stop for token limits,
- the end of the Arabic pass while waiting for confirmation to start English.

Run:

```
powershell -NoProfile -ExecutionPolicy Bypass -File "<this-skill-dir>/scripts/notify.ps1" -Title "UI sweep – comment <id>" -Message "<service>: <what is needed, in one line>"
```

Run it from the PowerShell tool, not Bash. Bash passes arguments in the ANSI code page, so Arabic text arrives as "????". The script returns immediately. It shows a topmost message box and a Windows notification, with a sound, in a separate process, so the run is never blocked waiting for someone to click OK. Raise the alert first, then ask in chat or log the pending decision. Send one alert per event, not one per retry.

### Practical notes

- Login sessions can expire mid-sweep. If you land on a login page, ask the user to sign in again, then resume from the saved draft (see above).
- Toasts often live outside the form (e.g. OutSystems `.feedback-message-text`). Record whether each toast vanishes on a **timer** or because the **error was fixed**. To tell them apart, re-trigger the error and leave it unfixed. A timer that hides an unfixed error is not dynamic validation; note it in Observation.
- Inline errors can behave differently per field type in the same form (e.g. upload/ID fields clear dynamically while text fields don't). Test at least one field of each type.
- Hidden file inputs: use Playwright's `setInputFiles` on `input[type=file]` with `test-data/attachments/sample.pdf`, not a click.
- The hand-picked KMLs in `test-data/kml/area-*.kml` are tracked and shared with the test suite. Don't modify or delete them; generate new ones into `test-data/kml/generated/` as above.

### Safety

You're operating on a real system. If a wizard ends with a payment step (الدفع), the "Next" on the step before it usually submits the request and issues an invoice. Treat that Next as a final submit: log it in `pending-decisions.md` and mark the payment step Could Not Check unless the user agrees. A stale toast covering a control (e.g. dropdown options) is part of the finding. Close it by clicking the toast, and record that the user would have to do the same. If the user later approves submitting, go back to each service's saved draft and finish the final step:
- Trigger the final step's error (submit with the terms or acknowledgement unticked), fix it, and watch for 16 s.
- Submit, and check whether stale errors stay behind the success dialog.
- Record the request number and status shown in the requests list, then rebuild that service's log.
- If the submit button stays disabled until the step is complete, the step is **Not Applicable**: no error message can appear.
- Never press Pay; a payment reference (e.g. SADAD) is fine.
- If a submit shows no confirmation, check the requests list and don't retry, to avoid duplicate requests.

Never press the final Submit/Pay/Confirm of a form unless the user explicitly says it's a test environment and that submitting is fine — you can check almost everything by filling fields and triggering validation without submitting. Don't enter real personal data; use obvious test values. If the environment looks like production, confirm with the user before typing anything.

## Step 5 — Produce the Excel log

Write a findings JSON file (format below), then run:

```
node <this-skill-dir>/scripts/build_log.js <findings.json> <output.xlsx>
```

Save the Excel file in the run folder under `reports/ui-comment-sweep/` described in "Run folder and timing" (one file per service), named `UI-Comment-Sweep_comment-<id>_<service name>_<YYYY-MM-DD_HHmm>.xlsx`. Use the same portal service name as the folder. Set `finished_at` just before the final build. The script prints the cycle time.

Findings JSON:

```json
{
  "portal": "Esnad Portal (UAT) – https://uat.example.com",
  "service": "Register New Account",
  "draft_request_id": "77587",
  "started_at": "2026-11-18T13:40:00+03:00",
  "finished_at": "2026-11-18T15:05:00+03:00",
  "pauses": [{"from": "2026-11-18T14:10:00+03:00", "to": "2026-11-18T14:25:00+03:00", "reason": "waiting for user login"}],
  "comment": "Mobile number field accepts alphabetic characters",
  "comment_id": "UI-042",
  "scope": "all services",
  "severity": "Major",
  "original_location": "Register New Account – Step 1",
  "rule": "Any mobile/phone input must reject non-digit characters on typing or on blur.",
  "checked_by": "Claude (portal-ui-comment-sweep)",
  "date": "2026-11-18",
  "forms": [
    {"name_en": "Register New Account", "name_ar": "تسجيل حساب جديد", "path": "/register", "steps": 3}
  ],
  "results": [
    {
      "form": "Register New Account",
      "path": "/register",
      "language": "EN",
      "element": "Mobile Number (Step 1)",
      "status": "Issue Found",
      "observation": "Typed 'abc123'; field accepted letters, no validation message on blur.",
      "test_data": "abc123",
      "screenshot": "screenshots/01-register-en.png"
    }
  ]
}
```

`status` must be one of: `Issue Found`, `No Issue`, `Not Applicable`, `Could Not Check`. If the comment has no severity, omit it; the script leaves the column blank.

The workbook has three sheets: **Summary** (comment, rule, counts by status and language), **Results** (one row per form × language × element, colour-coded by status, with screenshot hyperlinks), and **Forms Inventory**.

## Step 6 — Report back in chat

Keep it short:
- One line restating the comment and the rule you checked
- The scope: all services, or the one service checked
- Counts: X forms checked · Issue Found in N (EN a / AR b) · Could Not Check in M
- A short list of the forms where the issue was found
- Anything blocked that the user should help with (logins, test data, eligibility), and the items in `pending-decisions.md`
- The draft request number that was reused
- **Cycle time:** start → finish, total elapsed, time paused (token limits, waiting for the user), and active testing time
- The path to the Excel file (and one per service, if more than one service was tested)
