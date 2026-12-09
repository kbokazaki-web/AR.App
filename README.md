# Memory Space (web)

A digital monument at a fixed outdoor GPS spot, seen through the phone camera in the browser
(iPhone Safari and Android Chrome, no app). Visitors can only look. They add memories by scanning a
QR code that opens `add.html`: typed words (written or from a document), an optional username and an
optional photo. Every memory grows on the monument as a glowing orb you can tap to read.

Moderation: clean text appears right away; flagged text and every photo wait for owner approval;
3 reports hide a memory for review; rejecting deletes it and gives the poster's (scrambled) network
address a strike (2 = always reviewed, 4 = blocked); max 10 memories per hour per connection.

| Page | Who | What |
|---|---|---|
| `index.html` | Everyone | Start page |
| `add.html` | Visitors (QR code target) | Write (with dictation) or bring text from a document; optional photo and username |
| `view.html` | Visitors | The AR view at the monument's location; "Preview without being there" for desktop |
| `account.html` | Visitors (optional) | Create an account or sign in; edit or delete your own memories; change password; delete account |
| `owner.html` | The team | Owners: place/move/unmount the monument, manage the team. Owners and moderators: review queue, reject, forgive addresses, banned words |

## Accounts and the team

- **Visitors** don't need an account. If they're signed in when they add a memory, it's linked to their
  account so they can edit or delete it later on `account.html`. Edits are checked again like new memories.
  Their email is never shown; memories show the username they choose (or Anonymous).
- **Team**: owners and moderators sign in with the same kind of account. An owner invites someone from the
  Team section of `owner.html`: it makes a one-time code (valid 7 days). The person creates an account,
  opens `owner.html`, and enters the code. Owners can change roles or remove people there. The team always
  keeps at least one owner.
- **Email**: Supabase's built-in email sender only delivers to members of your Supabase organization, so
  turn **Confirm email** off (Authentication > Sign In / Providers > Email) or visitors can't create accounts.
  Password-reset emails need your own email sender (Authentication > Emails > SMTP Settings).
- **Code and dashboard access** are separate from the site's team: add people to the GitHub repo
  (Settings > Collaborators) and to the Supabase organization (Organization settings > Team).

## Setup (about 20 minutes)

1. Supabase: create a project, add your owner user (Authentication > Users > Add user, auto-confirm),
   replace OWNER_EMAIL (one place) in `backend/supabase_setup.sql` and run it in the SQL Editor.
   Then in Authentication > Sign In / Providers > Email, turn **Confirm email** off (see below).
2. Put the Project URL and publishable key in `js/config.js`.
3. Put `monument.glb` (and optional sound) in `assets/`.
4. Host the folder on any HTTPS static host (GitHub Pages, Netlify, Cloudflare Pages).
   Camera, GPS and compass only work over https.
5. Open `owner.html`, sign in, drag the pin to the spot, set the direction, Mount.
6. Make a QR code pointing to `https://your-site/add.html`.

Local testing: run `npx serve` (or `python -m http.server`) in this folder and open
`http://localhost:3000/view.html` → "Preview without being there". Phones need the https site.

Libraries load from jsDelivr: three.js 0.170, supabase-js 2, Leaflet 1.9.4, mammoth 1.8, pdf.js 4.10.
