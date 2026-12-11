# BlogDex setup / restore connection

## Announcements and free translations

Anyone can include `#announcement` in a post to display an Announcement badge (case insensitive, exact hashtag). This is a user-applied label, not an admin verification badge. No database migration is needed.

Every post has a Translate control with 80+ source/target language choices, including Hindi, Tamil, Telugu, Malayalam, Kannada, Marathi, Bengali, Gujarati, Punjabi, Urdu, and major world languages. Choose the actual original language before translating. The original text stays visible and unchanged; translations appear separately with right-to-left script support.

Translation uses the free MyMemory API directly from the browser: no key, paid subscription, new Supabase tables, or server configuration. Supported pairs and translation quality vary by provider; not every offered pair is guaranteed. Text is sent to MyMemory only when the reader clicks Translate. It is not submitted through MyMemory's contribution endpoint.

MyMemory limits anonymous free usage to 5,000 characters/day and each request to 500 UTF-8 bytes. Long posts are split into smaller segments; results are cached in memory for this tab. Exceeding the free quota shows an error; there is no paid fallback. Chunking may reduce sentence context. See [API specifications](https://mymemory.translated.net/doc/spec.php) and [usage limits](https://mymemory.translated.net/doc/usagelimits.php).

Deploy with `npx vercel --prod`. Local development works with the same browser API calls. Check with `node scripts/check-translation.mjs` and `npm run build`.

BlogDex supports text posts with one optional JPG, PNG, or WebP image (up to 5 MB). Videos are disabled. Posts still require a text caption.

## Profile pictures

Run [supabase/avatars.sql](supabase/avatars.sql) after `schema.sql`. In **Edit profile**, choose a JPG, PNG, or WebP file up to 5 MB and save. Profile pictures are public. Profiles without a picture display initials.

## Existing project: enable images

In PowerShell inside this folder:

```powershell
Get-Content -Raw .\supabase\images.sql | Set-Clipboard
```

Open your Supabase project → SQL Editor → New query. Paste and run. This creates the private `blogdex-images` bucket, adds the image column, and sets upload/read/delete permissions. Existing text and accounts are preserved. Do not rerun `remove-media.sql` after enabling images.

For a brand new Supabase project, run `supabase/schema.sql` first, then `supabase/images.sql`. Existing accounts and data cannot be restored by running SQL if you deleted the previous project. Create accounts again or restore your backup.

## Encrypted direct messages

Run [supabase/messages.sql](supabase/messages.sql) in the Supabase SQL Editor after `schema.sql`, then deploy the updated app over HTTPS. Messages has Inbox, Following, Search people, and Blocked views. Every send requires the sender to follow the recipient. Both accounts must enable messaging, and either account can block the other.

Reapply `messages.sql` for message actions. **Select messages** offers copy, forwarding, and deletion, plus reply when one message is selected. You can delete your own messages for everyone or hide messages from your inbox. **Clear conversation** clears the existing history on your side. **Enter to send** is enabled by default with Shift+Enter for a new line. DM translation uses MyMemory. Clicking **Send to MyMemory and translate** shares the selected message text with MyMemory.

The browser encrypts message text using Web Crypto (P-256 ECDH, HKDF-SHA-256, and AES-256-GCM). It stores the private key locally as a non-exportable key. Supabase stores public keys, encrypted recovery backups, ciphertext, and delivery metadata such as participants and timestamps. Users can restore their key on another browser with their recovery code. Keep the code in a password manager. If all unlocked browsers and the code are lost, the message history is inaccessible.

The conversation shield shows a safety code both participants can compare through a trusted channel. The current design uses long-lived account keys and has no forward secrecy or key rotation. It relies on trusted application code delivered to the browser. The report form sends the details the user enters to the admin's **Message reports** queue.

Run `node scripts/check-dm-crypto.mjs` and `npm run build`. Before public rollout, verify the messaging migration and live delivery on a staging Supabase project with two participating accounts and a third account that cannot access the history. Have the browser encryption and key handling independently reviewed before making public security claims.

## Supabase connection

Local `.env` already contains:

```dotenv
VITE_SUPABASE_URL=
VITE_SUPABASE_PUBLISHABLE_KEY=
```

If removed, add both variables in Vercel → blogdex → Settings → Environment Variables, for Production (and Preview/Development if needed). No separate Vercel Supabase integration is required. If the Supabase project was deleted, replace both values locally and on Vercel with the new project's URL and publishable key. If paused, resume it in Supabase Dashboard.

Then deploy the updated app and environment:

```powershell
npx vercel --prod
```

If you unlinked Vercel locally, first run `npx vercel link` and choose the existing lowercase `blogdex` project.

## Email confirmation

Supabase → Authentication → URL Configuration:
- Site URL: `https://blogdex.vercel.app`
- Redirect URLs: `https://blogdex.vercel.app/**` (and `http://localhost:5173/**` for local development).

The confirmation email template should link to `{{ .ConfirmationURL }}`. Expired or already used links require a fresh email: enter your email on the login screen and click **Need a new confirmation link?**. Try logging in first if you may already have confirmed.

## Checks

```powershell
node scripts/check-images.mjs
npm run build
```

Images use one-hour signed links. An already issued link can remain usable until it expires after moderation. Live database policies and email delivery must be checked on your Supabase project.
