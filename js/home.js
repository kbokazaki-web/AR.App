// Home page: once someone has unlocked Shrines (seen their first one), show the Shrines card and
// swap the altars' "something special might happen" teaser for a plain pointer.
import { shrinesUnlocked } from './unlocks.js';

if (shrinesUnlocked()) {
  document.getElementById('shrines-card').hidden = false;
  document.getElementById('altars-tip').textContent = 'Popular discussions become shrines. ✨';
}
