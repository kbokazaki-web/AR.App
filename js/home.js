// Home page: once someone has unlocked Shrines (by adding a memory to a discussion), show the
// Shrines card and swap the altars' "something special might happen" teaser for a plain pointer.
import { shrineAccess } from './unlocks.js';

shrineAccess().then((ok) => {
  if (!ok) return;
  document.getElementById('shrines-card').hidden = false;
  document.getElementById('altars-tip').textContent = 'Popular discussions become shrines. ✨';
});
