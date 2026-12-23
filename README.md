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
| `login.html` | Everyone | One sign-in page: sign in, create an account, forgot password (opened from the **Sign in** button at the top of every page) |
| `account.html` | Visitors (optional) | Create an account or sign in; edit or delete your own memories; change password; delete account |
| `discuss.html` | Everyone | Discussions: list, start one (title + topic, optionally pinned to a spot), share link + QR codes |
| `view.html?d=ID` | Everyone | A discussion's mini altar: place it on a table/floor near you, or go to its pinned spot; tap the altar for the topic |
| `add.html?d=ID` | Everyone | Add a memory to a discussion, with an 8-step positive-to-negative slider instead of emotions |
| `owner.html` | The team | Owners: place/move/unmount the monument, manage the team. Owners and moderators: review queue, reject, forgive addresses, banned words |

## Discussions, reactions and site settings

- **Shrines**: a discussion with enough memories (team setting "Becomes a shrine after", default 10) becomes a
  **shrine**: its own models (Shrine base, floating piece and memory object on the team page; otherwise the altar's,
  or a stand-in shrine), shown about 80 cm tall, switching over live. Only team members can pin a discussion when
  they make it; whoever started a shrine (signed in) can pin it from Your account, where they stand.
- **Shrines only for people who've joined in**: shrines aren't shown or mentioned until someone has added a memory
  to any discussion. Before that, shrine discussions are left out of the list, the home page and tours only hint
  that "something special might happen", and a shrine's link asks them to join a discussion first. Unlocking shows
  "Congratulations, you've unlocked Shrines!" and is remembered on the device, and on the account for signed-in
  people (carried over when they sign in). The team always sees shrines. Visit and reaction points at shrines
  need them unlocked.
- **Connection points**: signed-in visitors get points for looking at a main monument or a pinned shrine through
  the camera at its spot (5 s on screen, within about 75 m; again every 7 days per place), a bonus for adding a
  memory there **in person** (location checked when it's added; once a day per place, once approved), and points
  for reacting to other people's memories on monuments and shrines (once per memory, never your own; reactions
  have a daily maximum). Altars and unpinned shrines don't give points. Points, rewards and history are on Your
  account. The team sets every amount — visit, memory bonus, reaction, days before a repeat visit, and the daily
  reaction maximum — in Site settings › Connection points (as a draft, then Publish), and the rewards in the
  Connection points & rewards card (add/edit/hide rewards, mark claims as given).
- **Spending points**: claiming a reward spends its points and is instant (no team approval). Your account shows
  points left to spend, plus earned in total and spent on rewards; the history lists spending too. The team page's
  Claimed rewards is a record of who claimed what, to hand over anything physical.
- **Badges**: a reward can come with a badge, an emoji with an optional title such as “🦊 Trailblazer” (team page › rewards). Claiming it lets people wear it next
  to their name on all their memories (monuments, altars and shrines), old and new (the first badge is worn straight away). On Your account
  they pick which badge to wear, or none, and whether its title shows next to the emoji or only when someone taps it. Changing or deleting a reward updates its badge everywhere.
- **Monuments page** (`monuments.html`): every main monument to pick from, with its city, memory count and buttons to
  see it or add a memory. With the visitor's location: distances, nearest first, and addresses for those in their
  city. The home page's "See the monuments" opens it, and the viewer links back with "Choose another monument".
- **Memories list**: sort by most recent (default), oldest first or most reactions (remembered per device). Memories
  added since your last visit to that monument or altar (on a first visit, the last 3 days) that you haven't opened
  are marked **New**, with a count on the Memories button. Kept on the device only.
- **Editing without an account**: visitors who aren't signed in see a bold warning before posting that they can only
  edit or delete the memory until they close the window. After posting they get "Edit it", and the add page lists
  "Added in this window" memories to edit or delete. Each memory gets a random edit key kept only in that window
  (sessionStorage); the database stores just its fingerprint, and it stops working after 24 hours.
- **Mark all as read**: in the memories list, clears the New marks for that monument or altar.
- **Reaction types**: the team can add (up to 12), remove, rename and recolour reactions (Site & team tab), through
  the draft. Removing one takes it and its counts off every memory when published.
- **City and address**: each main monument has a city and a street address (team page › Monuments, with “Fill in
  from the map pin”). Everyone sees the city; the address, location hint and exact spot only reach visitors within
  the distance set in Monument settings (default 25 km), so the way there only shows to people in that city.
- **Type a location**: instead of standing at the spot, a shrine's creator (Your account) can type an address or place
  and pin the shrine there, and the team can type an address to move a monument's pin (then fine-tune it on the map).
  Searches use OpenStreetMap; only the words typed are sent.
- **Pinning safely**: pinning shows a warning that everyone visiting the site can find that location, and a
  discussion can't be pinned within 15 m of a placed main monument or 5 m of another pinned discussion.
- **Memory counts** (team page › Site settings): how many memories the main monument needs to glow, altars and
  shrines need to glow, and a discussion needs to become a shrine. Changes go through the draft like everything else.
- **Any 3D format**: models can be .glb, .gltf (single file), .fbx, .obj, .stl, .ply, .dae, .3mf or .usdz. GLB keeps
  materials/textures/animation best; models in centimetres (Unreal exports) are scaled to metres automatically.
- **Add without leaving**: in the viewer, "Add a memory" opens the form in a panel over the camera view
  (`add.html?embed=1` in a frame), so a placed relic or the AR view stays exactly where it is; the new
  memory's light appears as soon as it's sent.
- **Browser notice**: a small, quiet line under the Memory Space name on every page and the viewer's start screen:
  "Works best in Chrome or Safari on a tablet or phone." In other browsers (Firefox, Samsung Internet, apps' built-in browsers like
  Instagram) it says the camera may not work there, with small Open in Chrome (Android) / Copy link links
  (`js/browser-notice.js`).
- **Drafts, preview and publish**: changes on the team page (switches, colours, slider labels, reaction emoji,
  models, monument names and placement) are saved to a draft first. The draft bar at the top of the team page
  lists them, with **Preview the site** (opens any page with `?preview=draft`: a yellow bar shows you're previewing;
  only signed-in team members see the draft), **Publish** (all changes go live at once) and **Discard**. Models and
  monuments need an owner to publish. Moderation (approve/reject/delete), team invites, banned words, creating
  and deleting monuments still happen straight away.
- **How it works tour**: a guided walkthrough on the real pages (`js/tutorial.js`): a glowing circle highlights
  each button with a short note, carrying on home → viewer → add a memory → discussions. A pop-up offers it to
  anyone not signed in (once per visit; signed-in people aren't asked); "How it works" links and the viewer's ? button start it any time. Edit the words in `TOURS`.
  Placing a relic: the relic tour explains how placing works (worded for Android's AR ring or iPhone's
  "Place here") with tips, and the first time someone places one, a short walkthrough points at the
  instructions bar, Move it / Place here, the Size bar and Exit (`TOURS.placing`; the ? button replays it).
- **Sharing**: every QR code (viewer's Share button, discussion share card, team page) has Share (the
  phone's share sheet, with the QR picture), Save QR (a labelled PNG, good for printing), Copy link and Copy QR.
- **Moderation**: the team can **Delete** (gone for good, no strike), or **Reject** (hidden + a strike for the
  poster). Rejected memories and discussions are kept in "Blocked and rejected" on the team page, where they
  can be restored (the strike is taken back) or deleted forever; addresses with strikes can be reinstated.
- **Several main monuments**: owners can create, name, place and delete as many as they like on the team
  page (Monuments card), each with its own memories, links and QR codes (`view.html?m=ID`, `add.html?m=ID`).
  Visitors without a link see the nearest mounted one and can switch on the start screen.
- **Discussions** are mini altars (about 50 cm tall) with a title and a topic. Anyone can start one;
  it can optionally be pinned to where they're standing. Anyone can open any discussion on a table or
  the floor near them: on Android (AR) you tap to set it down on a detected surface and it stays put;
  on other phones it's placed in front of you at about table height. Tapping the altar shows the topic.
  Memories in a discussion must pick a step on an 8-step slider (1 very positive ... 8 very negative); the team sets the
  8 colours. The team can upload an altar base and floating piece (Unreal models).
  When an altar is shown through the camera, people can resize it to fit their table or space (Size
  slider, or pinch; 20 cm to 1.5 m, remembered on their phone). The team can turn this off.
- **Base + floating piece**: the monument and every altar are a base on the ground/table plus a piece
  that hovers above its centre, slowly bobbing, turning and glowing: softly at first, then in the top
  emotion colour once the glow turns on (fading between colours on a tie). It rises a step with each
  memory that has an emotion or slider colour, and reaches its highest at 5, when the glow turns on.
  Upload each part separately.
- **Reactions**: 5 emoji (❤️ 🫂 😢 🤯 😓 by default; the team can change them) on every memory, one of
  each per person (per account, or per device without one). Counts are kept with each memory.
- **Glow**: once more than 4 of a monument's memories have an emotion (or slider colour, for an altar), it
  gets an aura and rays in the most-picked colour; ties show every tied colour. The 2 memories with the
  most emoji reactions shine brighter than the rest. Settings: `glow` and `memories.firefly.highlight`.
- **Site settings** (team page, owners and moderators): switches for photo / discussion / all-memory
  approval, showing the main monument, and what visitors can do (add memories, start discussions, pin
  them, open altars nearby, photos, documents, reactions, creating accounts). The database enforces them.

## Emotions and models

- Visitors can pick an emotion for their memory: Happy, Sad, Angry, Surprised, Excited, Disgust, Fear
  or Hopeful (optional). Each emotion has a colour; owners and moderators change colours on the team
  page, and the monument updates within about 20 seconds.
- Owners upload the monument and the **memory object** (what each memory looks like) on the team page.
  Each memory object is tinted with its emotion's colour. Name a material **Emotion** (or **Tint**) in
  Unreal to colour only that part; otherwise the whole object is tinted. Keep it light (one per memory).
  Uploads go to Supabase Storage (max 50 MB each) and replace the previous file.
- The viewer uses: uploaded model > file in `assets/` > built-in placeholder (orb for memories).

## Accounts and the team

- **Visitors** don't need an account. If they're signed in when they add a memory, it's linked to their
  account so they can edit or delete it later on `account.html`. Edits are checked again like new memories.
  Their email is never shown; memories show the username they choose (or Anonymous).
- **Team**: owners and moderators sign in with the same kind of account. An owner invites someone from the
  Team section of `owner.html`: it makes a one-time code (valid 7 days). The person creates an account,
  opens `owner.html`, and enters the code. Owners can change roles or remove people there. The team always
  keeps at least one owner.
- **Supabase URL settings**: Authentication > URL Configuration > Site URL should be
  `https://<your-site>/login.html`, so password-reset and confirmation links open the sign-in page.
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
3. Upload your Unreal models on the team page (`owner.html` > Unreal models), as glTF binary (.glb):
   monument base, monument floating piece, memory object, altar base, altar floating piece. (Or put
   `monument.glb`, `monument-float.glb`, `memory.glb`, `altar.glb`, `altar-float.glb` in `assets/`.)
   Model each floating piece around its own middle; the site positions it above the base.
4. Host the folder on any HTTPS static host (GitHub Pages, Netlify, Cloudflare Pages).
   Camera, GPS and compass only work over https.
5. Open `owner.html`, sign in, drag the pin to the spot, set the direction, Mount.
6. Make a QR code pointing to `https://your-site/add.html`.

Local testing: run `npx serve` (or `python -m http.server`) in this folder and open
`http://localhost:3000/view.html` → "Preview without being there". Phones need the https site.

Libraries load from jsDelivr: three.js 0.170, supabase-js 2, Leaflet 1.9.4, mammoth 1.8, pdf.js 4.10.

## Updating the site's files

Browsers keep copies of the site's files. So a page never mixes an old copy of one file with a new copy
of another (which can leave a page blank), every page loads its scripts and stylesheet with a version
number. After changing anything in `js/` or `css/`, run:

    python3 tools/stamp_version.py

It updates the version on every page (the import map, script tags and stylesheet link).
