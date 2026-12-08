# Your workspace as a tile in the intranet: setup guide

**What you get:** a tile **"Projekte & Berichte"** in the Wattstone Intranet. It opens your workspace (projects, progress, weekly reports) without a separate login.
- **Only people you choose** see the tile.
- You can edit. Others can only look, unless you allow more.
- Everyone else's intranet stays exactly as it is.

**Time:** about 20 minutes, plus Fabian's approval.
**Cost:** Render charges about **$7.25 per month** for the workspace (a "Starter" server plus 1 GB of storage). A free server would lose all your projects every time it restarts.

---

## Part 1: Fabian approves the intranet change (he does this)

The intranet needs a small update so it knows about the new tile. I've prepared it in your copy of the intranet.

1. Open this link, logged in to GitHub:
   https://github.com/nyxorsz-cloud/wattstone-intranet/compare/beta...zaunpv-art:wattstone-intranet:claude/task-api-token
2. Click **Create pull request**, write e.g. "Projects & reports tile + task API token", and click **Create pull request** again.
3. Send Fabian the link and ask him to check and **merge** it.

What the change does, for Fabian:
- It adds a tile "Projekte & Berichte" with single sign-on (like the planner), plus two new permissions: "Projekte & Wochenberichte ansehen" (view) and "… bearbeiten" (edit).
- These permissions are not given to admins automatically; they're given per person.
- The task API also accepts a token, but only if `TASK_API_TOKEN` is set.
- All 187 tests pass and the build works.

Once Fabian merges it, Render puts the new intranet version live by itself within a few minutes.

## Part 2: put your workspace online (you, on Render)

1. Log in at https://dashboard.render.com.
2. Click **New +** → **Blueprint**.
3. Connect GitHub if Render asks, and pick the repository **zaunpv-art/Betonzaun-Konfigurator**.
4. Choose the branch **claude/tender-davinci-mkh4wi**.
5. Render shows one service, **wattstone-reports**, and asks for a few values:
   - `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` are the mail account for the weekly e-mail. You can **leave them empty for now**; the e-mail just won't be sent until they're filled in.
6. Click **Apply** / **Deploy Blueprint**. The first start takes a few minutes.
7. When it's green ("Live"), copy its address at the top, e.g. `https://wattstone-reports.onrender.com`.

## Part 3: connect the two (you, on Render)

1. In Render, open **wattstone-reports** → **Environment**.
2. Find **INTRANET_SSO_SECRET**, click the eye icon, and **copy** the value.
3. Go back and open the intranet service **wattstone-intranet-beta** → **Environment** → **Add Environment Variable**:
   - Key: `SSO_REPORTS_SECRET`
   - Value: paste what you copied
4. Click **Save Changes**. The intranet restarts by itself, which takes a few minutes.

Both sides now share the same secret, so the intranet can tell your workspace who's opening it.

## Part 4: switch on the tile (you, in the intranet as admin)

1. Open the intranet's admin area → tab **Tools**.
2. Find **"Projekte & Berichte"**:
   - **URL:** paste the address from Part 2, step 7.
   - **Status:** set it to **ACTIVE** (it was "COMING_SOON").
   - Save.
3. Open the admin tab **Mitarbeiter** → **yourself** → tick:
   - ✅ **Projekte & Wochenberichte ansehen**
   - ✅ **Projekte & Wochenberichte bearbeiten**
   - Save.
4. Reload the intranet. The tile **Projekte & Berichte** is there. Click it, and you're in.

## Sharing with other people

In the intranet's admin tab **Mitarbeiter**, open that person and tick:

| They should… | Tick |
|---|---|
| look at everything, but change nothing (e.g. the boss) | **Projekte & Wochenberichte ansehen** |
| also add and edit projects and comments | **ansehen** + **bearbeiten** |

To take access away, untick it again. It applies from their next click on the tile, and an open window stops working within 12 hours.

Good to know:
- **Fabian**, as main admin ("Master-Admin"), automatically has every permission, so he can always open it.
- The **comments** in your workspace automatically show the name of whoever wrote them.

---

## Later (optional): connect Claude

Claude connects to your workspace using the key **REPORT_API_KEY**, found in Render → wattstone-reports → Environment. When you want to set this up, tell me and I'll guide you. You'll enter the key in a secure form, not in the chat.
