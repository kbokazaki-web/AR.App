// Home page: shrines are only mentioned to people who have joined a discussion (added a memory to
// one). For them, a quiet line in the Altars section replaces the "something special" tip.
import { shrineAccess } from './unlocks.js';

shrineAccess({ celebrate: true }).then((ok) => {
  if (!ok) return;
  document.getElementById('altars-tip').hidden = true;
  document.getElementById('shrines-line').hidden = false;
});
