# Request: API token for the Wattstone Intranet

**To:** Fabian
**About:** connecting the weekly report tool and Claude to the intranet's tasks

## What this is for

I track my marketing and web work for Wattstone and Betonga, and Claude helps with it. A small report tool then e-mails a weekly summary to bm@wattstone.de and bm@betonga.de with progress, results, ad spend and shop sales.

I'd like those tasks to live in the intranet, not in a separate app. For that, the tool and Claude need a way to call the intranet's existing tasks API without a browser login.

## The smallest change that would do it

The idea is to accept an API token on the existing `/api/tasks` routes, in addition to the session cookie. No new endpoints are needed.

1. **A service user,** for example "Report Bot", with only the permissions it needs: read, create and update tasks, and comment on them.
2. **A token for that user,** sent as `Authorization: Bearer <token>`.
   - Store only a hash of it, e.g. SHA-256, in the DB or an env var on Render.
   - Make it revocable: deleting or rotating the token cuts access straight away.
   - It's fine if only an admin can create it. A single token is enough.
3. **Token handling in the auth check:** wherever the API currently resolves the logged-in user from the cookie, also accept the bearer token and resolve it to the service user.
   - Restrict it to `/api/tasks/**`, so the token can't reach leave, complaints, users and so on.
   - Rate limiting or logging that "Report Bot did X" would be a nice extra.

## What the tool would call

These are the routes the intranet frontend already uses:

| Call | Used for |
|---|---|
| `GET /api/tasks?scope=all&…` (status, q, page) | weekly report: open, in progress and done tasks |
| `GET /api/tasks/:id` | one task with its comments |
| `POST /api/tasks` | Claude creates a task (title, description, priority, dueDate, assigneeIds) |
| update route for `/api/tasks/:id` (status, description, due date…) | Claude marks steps done or adds results |
| comment route for a task | Claude posts progress notes |
| `POST /api/tasks/bulk` | not needed |

The tool would never delete tasks.

## Questions for you

1. Is there a field to mark the company? I report separately for **Wattstone GmbH** and **Betonga GmbH**. A tag, label or category would do, otherwise I'd use a title prefix like `[BG]`.
2. Can tasks have sub-steps or a checklist? My projects have ordered steps, and the progress bar comes from them. If not, I'd keep the steps in the description.
3. What are the exact update and comment routes and payloads? Is `version` required for updates (optimistic locking)?

## How to test once it's live

```bash
curl -H "Authorization: Bearer <token>" "https://wattstone-intranet-beta.onrender.com/api/tasks?scope=all"
```

This should return the task list as JSON instead of `401 Nicht angemeldet`.

Please send the token to me privately, not in a group chat or by e-mail. I'll put it into Claude's secure credential form, and Claude never sees the value itself.
