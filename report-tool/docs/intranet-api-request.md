# Intranet: API token for the report tool, step by step

**For:** Fabian
**Goal:** the weekly report tool and Claude can read and update intranet **tasks** with a token instead of a browser login. Nothing else in the intranet becomes reachable with it.
**Time needed:** about 30–60 minutes.

---

## Step 1 – Create a bot user

1. Log in to the intranet as admin and go to **Users**.
2. Create a user called **Report Bot**. Any e-mail works, e.g. `report-bot@wattstone.de`; it never logs in.
3. Give it only the task permissions: view, create and edit tasks, comment, and assign if needed. Give it nothing for leave, complaints, users or inventory.
4. Note the bot's **user id**, from the DB or the URL of its user page.

## Step 2 – Generate the token

Run this on your own computer:

```bash
openssl rand -hex 32
```

This is the **token**. Keep it safe, because you'll hand it over in step 8.

Then make its hash:

```bash
echo -n "PASTE_TOKEN_HERE" | shasum -a 256      # macOS
echo -n "PASTE_TOKEN_HERE" | sha256sum          # Linux
```

Copy the 64-character hex string. Only the **hash** goes on the server, never the token itself.

## Step 3 – Add two env vars on Render

Render dashboard → the `wattstone-intranet-beta` service → **Environment** → add:

| Key | Value |
|---|---|
| `REPORT_BOT_TOKEN_SHA256` | the hash from step 2 |
| `REPORT_BOT_USER_ID` | the bot's user id from step 1 |

## Step 4 – Add a helper file

Create `lib/report-bot.ts`, or put it wherever your auth helpers live:

```ts
import { createHash, timingSafeEqual } from "node:crypto";
import { headers } from "next/headers";

/** True when the request carries the Report Bot's bearer token. */
export async function isReportBot(): Promise<boolean> {
  const expected = process.env.REPORT_BOT_TOKEN_SHA256;
  if (!expected) return false;                       // feature off when not configured
  const auth = (await headers()).get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const got = createHash("sha256").update(auth.slice(7).trim()).digest();
  const want = Buffer.from(expected, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}
```

On an older Next.js where `headers()` isn't async, drop the `await`.

## Step 5 – Use it in the task routes only

In **every route file under `app/api/tasks/`** (e.g. `route.ts`, `[id]/route.ts`, `[id]/comments/…`), find the line that gets the logged-in user. It probably looks something like `const user = await requireUser()` / `getSessionUser()`. Change it to:

```ts
import { isReportBot } from "@/lib/report-bot";

const user = (await isReportBot())
  ? await getUserById(process.env.REPORT_BOT_USER_ID!)   // your existing "load user by id" function
  : await requireUser();                                 // existing cookie login, unchanged
```

Make sure the bot user goes through the **same permission checks** as a normal user, so it only gets what you gave it in step 1.

Do **not** change the shared auth helper itself. That way the token only works on `/api/tasks/**`, and every other route keeps answering `401` to it.

## Step 6 – CSRF / origin check (only if you have one)

If POST/PATCH/PUT requests check the `Origin` header or a CSRF token, skip that check when `isReportBot()` is true. A server-to-server call has no browser origin, and a bearer token isn't vulnerable to CSRF.

## Step 7 – Deploy and test

Deploy, then run:

```bash
URL=https://wattstone-intranet-beta.onrender.com
TOKEN=the_token_from_step_2

curl -i "$URL/api/tasks?scope=all" -H "Authorization: Bearer $TOKEN"   # expect 200 + JSON
curl -i "$URL/api/tasks?scope=all"                                      # expect 401
curl -i "$URL/api/tasks?scope=all" -H "Authorization: Bearer wrong"     # expect 401
curl -i "$URL/api/leave"           -H "Authorization: Bearer $TOKEN"    # expect 401 (not allowed)
```

Then check that normal browser login still works.

## Step 8 – Hand over the token

Send the token to me privately, e.g. in a password manager share or a direct message, not a group chat. I'll enter it in Claude's secure credential form, and nobody sees it after that.

**To revoke access later:** delete `REPORT_BOT_TOKEN_SHA256` on Render, or replace it with a new hash, and redeploy. The old token stops working straight away.

---

## Three quick questions (a one-line answer each is enough)

1. **Company:** is there a field, tag or category to mark a task as **Wattstone GmbH** or **Betonga GmbH**? If not, I'll prefix titles with `[WS]` / `[BG]`.
2. **Sub-steps:** can a task have a checklist or sub-tasks? My progress bars use them. If not, I'll keep the steps in the description.
3. **Routes:** what are the exact routes and bodies for *updating* a task and *posting a comment*? Is the `version` field required on updates?
