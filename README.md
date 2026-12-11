# Campus Connect

Campus Connect is a verified university community with private campus feeds and an inter-university feed. This branch retains the existing `blogdex_` database objects, storage bucket names, auth storage, and messaging keys.

## SQL run order

Apply and verify in a **local or test Supabase project** first. Each Campus Connect migration is transactional. Run the files in the listed order, one per SQL Editor query.

| Starting point | Run in order |
| --- | --- |
| Existing BlogDex with the current image, avatar, and messaging schema | `supabase/campus-1.sql` → `supabase/campus-2.sql` → `supabase/campus-3.sql` → `supabase/campus-4.sql` → `supabase/campus-5.sql` |
| Fresh test project | `supabase/schema.sql` → `supabase/images.sql` → `supabase/avatars.sql` → `supabase/messages.sql` → the Campus Connect migrations above |
| Campus Connect with migrations 1–4 already applied | `supabase/campus-5.sql` |

If an existing project lacks one of the base features, apply its current base file **before** `campus-1.sql`. Stop if a migration reports an error. Campus migrations can be reapplied in order. The base setup scripts stop after Campus Connect is installed. Do not run archived copies of those scripts against the upgraded database.

## First university and admin

Universities are added by your site's super admin. If the university picker is empty, check that the app's `VITE_SUPABASE_URL` and publishable key point to the same Supabase project where you ran the campus migrations and added universities.

The existing BlogDex admin becomes the Campus Connect super admin. To identify the account, run this read-only query in your project's SQL Editor:

```sql
select u.email, p.username
from public.blogdex_admin a
join auth.users u on u.id = a.user_id
join public.blogdex_profiles p on p.id = a.user_id;
```

1. If a fresh test project returns no rows, sign up, confirm your email, and finish your profile. Replace `YOUR_ADMIN_EMAIL_HERE` in `supabase/setup-admin.sql` with that email and run the script in the test project's SQL Editor. The script replaces the single admin if one already exists.
2. Sign in with that account and open **Campus desk**. It is available on the verification screen before the admin joins a campus.
3. Select **Add university**. Then select that university under **Allowed email domain** and save the exact domain, such as `students.example.edu`. Students with a confirmed login at that domain can use **Verify**. Saving a domain is optional for invites and manual approval. Disabling a domain stops new verification by that domain and preserves existing memberships.
4. To invite someone, choose the university and select **Create a single-use invite**. Give them the resulting code. They confirm their account email, finish their profile, and paste it under **Campus invite code**. For manual approval, they choose the university and send a request, which the admin or campus moderator reviews in **Campus desk**.

### Demo code

After applying `supabase/campus-5.sql`, run `supabase/demo-invite.sql` in a **local or test project**. It adds **Demo University** and returns a fresh `demo_invite_code`. Share that same code with your testers. Each can enter it under **Campus invite or coupon code** on **Verify your campus** with a confirmed test account that has not joined a campus. It works once per account for seven days and needs no domain or manual approval. Previously issued codes are still single use, so generate a new code to share.

## How it works

- **Verification.** The current confirmed Auth email is matched to an exact domain. Existing users can use that email, confirm an updated college login email, redeem a single-use invite valid for seven days, or request approval. A valid invite verifies immediately. Campus moderators review requests for their campus. Requests accept a short text explanation. Moderators should verify through their campus process without collecting ID documents in the app. If the verified account email changes, the user must verify again. Memberships stay tied to their original campus. Legacy posts stay hidden until the author's campus is verified, then become campus-only.
- **Feeds.** My Campus shows local posts and approved promotions. Inter-Uni shows posts shared with all universities. Following includes people and clubs you follow, subject to audience rules. Verified users can browse profiles, follow, and DM across universities. The sender must follow the recipient and the existing blocking rules still apply.
- **Moderation.** The super admin assigns campus moderator and organiser roles. Moderators handle their own campus's posts and approvals. An inter-university post is moderated by its author's campus. Promotions require approval from the receiving campus's moderator. DM reports remain in the super admin's desk. Structured entries use the existing post report flow.
- **Campus resources.** Events use a monthly calendar, RSVP counts for your campus, and opt-in deadline reminders in Notifications during the final 24 hours. Verified clubs can post announcements. Event teams accept or decline join requests. Gig filters cover skills, work mode, and minimum pay in the selected currency. Pay-to-apply solicitations are prohibited and reportable. Skill profiles are self-reported.
- **Blogs and challenges.** Blogs support 20,000 characters, a cover image, and private drafts. The super admin can open one writing and one coding challenge per UTC month. Students submit plain text. Campus moderators score entries from their campus after submissions close. Leaderboards total campus scores per challenge and across both tracks for the month. No submitted code is executed.
- **Check-in and utilities.** An event owner or campus moderator can generate a check-in QR code from one hour before the event until twelve hours after it starts. Codes expire after ten minutes and can be typed if camera or QR scanning is unavailable. Attendees can print or save their certificate as PDF. A displayed QR code can be shared, so it is not proof of physical presence. Campus utilities include lost and found, notes and resource links, senior Q&A via comments, and book resale.
- **Images and translation.** Profile pictures and post attachments use authenticated downloads. JPG, PNG and WebP are supported up to 5 MB. MyMemory translates posts and DMs only when requested. Translating a DM shares the selected message text with MyMemory. [MyMemory privacy terms](https://mymemory.translated.net/terms-and-conditions)
- **Updates.** Active community screens poll every 20 seconds and active DMs every eight seconds, with immediate refresh after your own actions and on window focus. The private tables were removed from Supabase Postgres Changes because its DELETE events do not enforce RLS. [Supabase Realtime documentation](https://supabase.com/docs/guides/realtime/postgres-changes)

## Local checks

Use Node 24. Supply only the **test** project's URL and publishable key in your local environment as `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Use `npm run dev` for the local app.

```powershell
npm run build
node scripts/check-images.mjs
node scripts/check-translation.mjs
node scripts/check-dm-crypto.mjs
node scripts/check-campus.mjs <path-to-an-existing-PGlite-dist/index.js>
```

The last check creates an isolated, in-memory PostgreSQL instance with test doubles for Supabase Auth and Storage. It exercises the actual SQL migrations twice, policy checks, both verification paths, moderation, and content workflows. It does not contact Supabase. No test engine is added to the app dependencies.

### Staging checks for Supabase behavior

1. Create two universities and verified users at both, including a moderator in each. Add an unverified user and open an incognito window. Try direct post and profile URLs before and after verification. Verify an expiring invite works once and a manual request is reviewable only by the permitted campus.
2. As a student in university A, create a campus post with an image and comment, and an all-university post. In university B, test the same content through the feed, search, trending, profile, direct URL, comments, and the authenticated Storage API. In a test owner session, seed a foreign bookmark and notification referencing a campus post and verify university B cannot retrieve their rows or content. Verify anonymous and unverified Storage requests fail. Check previously issued signed links at their expiry and allow for CDN cache lifetimes.
3. Follow and send an encrypted DM across campuses. Try with a suspended or unverified recipient and with a block in either direction. Check that a campus moderator cannot open the DM report queue or moderate the other campus's posts.
4. Exercise event registration and reminders, cross-campus promotion approve and decline, team join requests, gig reporting, blog draft privacy, coding submission text and scoring, check-in QR scanning and expiration, and certificate printing. Check both mobile and desktop layouts.

## Backup and rollback

1. Before an upgrade, take a restorable database snapshot or export using authorized Supabase backup tooling. Include Auth users, profiles, posts and relationships, messaging rows and the relevant schemas and grants. Back up objects in `blogdex-images` and `blogdex-avatars` separately. A database dump does not contain Storage file contents. Do not copy passwords, recovery codes, or credentials into the repository.
2. Record the application commit and SQL run order. Restore the backup into a separate test project and verify that both database rows and storage objects are usable. Confirm the saved application build works with that restore.
3. Each migration rolls back its transaction if it fails. On a failed cutover, limit access while diagnosing and retain a second snapshot of the current state to preserve new writes. For a complete rollback, restore the pre-upgrade backup to a separate project, restore the files, and test with the saved app commit before switching traffic under a separately authorized plan. Reconcile newer writes explicitly. Running old setup scripts or swapping only the client build is not a safe schema rollback.
4. Turning off public reads prevents new unauthorized requests after cutover. Previously issued signed URLs and already downloaded copies cannot be retroactively withdrawn by this migration. Do not put signing-key changes or cache purges into the schema rollout. [Supabase Storage signing keys](https://supabase.com/docs/guides/storage/security/signing-keys)

The existing DM encryption uses long-lived account keys and has no forward secrecy or key rotation. Preserve the original app origin and browser key storage, or use the existing recovery codes when changing devices. Independent security review and a real Supabase staging run are still necessary before a public release.
