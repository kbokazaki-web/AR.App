// ---------------------------------------------------------------------------
// Memory Space: settings. This is the only file you normally need to edit.
// ---------------------------------------------------------------------------

export const CONFIG = {
  // Supabase > Project Settings > API. The publishable (or legacy anon) key is safe in a website;
  // the database rules decide what it can do. NEVER put the secret / service_role key here.
  supabaseUrl: 'https://obzwhzpdfjauzptcnplw.supabase.co',
  supabaseKey: 'sb_publishable_tkVSrRHyEcPQeZVmkGYTTQ_Sc9sdUjf',

  // Your monument, exported from Unreal with the glTF exporter (.glb, in metres).
  // Owners can upload it on the team page (owner.html); that upload is used first.
  // Otherwise this file is used, and if it's missing too, a placeholder sculpture is shown.
  model: {
    url: 'assets/monument.glb',          // the base
    floatUrl: 'assets/monument-float.glb', // the floating piece above it
    // If the monument faces the wrong way after you set its direction on the owner page, adjust this once.
    headingOffsetDeg: 0,
    scale: 1,
    placeholderHeightM: 1.83,   // height of the stand-in sculpture shown until a monument is uploaded (about 6 ft)
  },

  // Monument glow: an aura with rays in the most-picked emotion's colour (slider colour on an altar),
  // once more than 4 memories have one. Ties show every tied colour. Colours are set on the team page.
  glow: {
    enabled: true,
    minFeelingMemories: 5,   // "more than 4" memories with an emotion / slider colour
    rayCount: 16,
    strength: 0.55,          // 0 = invisible, 1 = very bright
  },

  // The floating piece above the base of the monument and of each altar.
  float: {
    gapRatio: 0.15,          // space between the base and the floating piece (fraction of the piece's height)
    bobRatio: 0.08,          // how far it bobs up and down (fraction of its size)
    bobSeconds: 6,           // one full up-and-down
    spinDegPerSec: 8,        // slow turn
    raiseRatio: 0.6,         // full rise once the glow turns on (fraction of its size); each memory with a feeling before that adds a fifth
    raiseSeconds: 2,         // how gently it rises (or sinks back)
    idleColor: '#FFE7B0',    // its glow before the emotion glow turns on
    idleGlowStrength: 0.35,
    glowStrength: 0.9,       // its glow once the emotion glow is on
    colorFadeSeconds: 4,     // on a tie, how long each colour shows before fading to the next
  },

  // Discussions' mini altars (small, table-top). Owners can upload an altar model on the team page;
  // otherwise this file, otherwise a stand-in pedestal with a glowing crystal.
  altar: {
    url: 'assets/altar.glb',              // the base
    floatUrl: 'assets/altar-float.glb',   // the floating piece above it
    heightM: 0.5,
    resize: { min: 0.4, max: 3 },          // how small/big people can make an altar (×heightM: 20 cm to 1.5 m)            // how tall an altar is (its memories scale with it)
    tableDropM: 0.6,         // "Place it near me" without AR tracking: set it this far below your eyes (about table height)
    nearbyDistanceM: 1.0,    // ... and this far in front of you when you aren't aiming down at something
    minDistanceM: 0.6,       // at a pinned spot, you're never placed closer than this to its edge
  },

  // A shrine: a discussion with enough memories (team setting) gets its own models, is a bit bigger,
  // and can be pinned to a spot by whoever started it.
  shrine: {
    url: 'assets/shrine.glb',              // the base
    floatUrl: 'assets/shrine-float.glb',   // the floating piece above it
    memoryUrl: 'assets/shrine-memory.glb', // its memory object
    heightM: 0.8,
  },

  // Ambient sound exported from Unreal (.mp3 or .m4a). Leave url empty for no sound.
  // It's positional: louder near the monument.
  sound: {
    url: '',             // e.g. 'assets/monument-sound.mp3'
    volume: 0.8,
    refDistanceM: 6,     // full volume within about this distance
    loop: true,
  },

  view: {
    showWithinM: 150,        // further than this: show distance + direction instead of the monument
    cameraHeightM: 1.5,      // how high a phone is held above the ground
    fovDeg: 63,              // match the phone camera; adjust if the monument seems to slide as you turn
    approxAccuracyM: 15,     // GPS worse than this: show "position is approximate"
    refreshSeconds: 20,      // how often new memories and statue moves are fetched
    compassOffsetDeg: 0,     // calibration if north seems off on all phones

    // Keeping the monument still (phone GPS wobbles by several metres, more indoors):
    deadZoneM: 2.5,          // the monument only shifts when your position changes by more than this
    walkSpeedMps: 1.5,       // how fast people are assumed to walk (used to smooth GPS readings)
    walkingShakeMps2: 0.6,   // phone shake that counts as walking (below it you're treated as standing still)
    ignoreAccuracyM: 40,     // readings vaguer than this are ignored once a better one has been seen
    minDistanceM: 1.8,       // you're never placed closer than this to the monument's edge
    // Outdoor monuments are hidden (with an arrow pointing the way) when GPS is vaguer than this,
    // because that usually means you're indoors and it would show through walls.
    outdoorAccuracyM: 25,
  },

  memories: {
    // The object each memory appears as, exported from Unreal (.glb). Owners can upload it on the
    // team page; that upload is used first, then this file, then a plain glowing orb.
    // It's tinted with the memory's emotion colour: name a material "Emotion" (or "Tint") in Unreal
    // to colour only that part; otherwise the whole object is tinted.
    objectUrl: 'assets/memory.glb',
    objectSizeM: 0.3,        // the memory object's largest side, in metres
    nodeRadiusM: 0.14,       // size of each memory's glowing core (when there's no memory object)
    // Where memories go: spread evenly around the monument in height bands (layers), each new
    // memory in the next layer and the biggest gap. More layers on taller monuments.
    lowestM: 0.5,            // height of the lowest layer
    layerSpacingM: 0.8,      // roughly one layer per this much monument height
    maxLayers: 6,
    // Firefly movement: every memory wanders slowly on its own meandering path around its own
    // spot and glows brighter and dimmer. Memories on Memory_0.. sockets in the model stay put.
    firefly: {
      enabled: true,
      speed: 0.45,            // how lively the drifting is: 0.45 = very slow (about 4 cm a second); 1 = about twice as fast
      wanderDeg: 35,          // how far each one strays sideways around the monument (capped so they keep their distance)
      wanderRadiusM: 0.3,     // ... in and out from the monument
      wanderHeightM: 0.35,    // ... up and down
      glowSizeM: 0.8,         // size of the soft glow around each memory
      pulseSeconds: [3, 7],   // how long one slow brighten-and-dim takes (each memory differs)
      minGlow: 0.35,          // dimmest point of the pulse (never fully dark, so they stay tappable)
      // The memories with the most emoji reactions shine brighter than the rest.
      highlight: { count: 2, glowScale: 1.8, coreScale: 1.35, brightness: 1.7 },
    },
    // Colours for memories with no emotion picked. (Emotion colours are set on the team page.)
    colors: { typed: '#ffd36b', document: '#c8a7ff', photo: '#7fd1ff' },
  },

  photos: {
    maxSidePx: 2048,     // photos are shrunk before upload (also strips hidden location data)
    jpegQuality: 0.85,
  },

  // These match the database rules in backend/supabase_setup.sql; change both together.
  limits: {
    maxBodyChars: 2000,
    maxTitleChars: 120,
    maxNameChars: 40,
  },
};
