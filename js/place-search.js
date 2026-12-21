// "Type a location": search for a place or street address (OpenStreetMap) and pick one of the
// results. Used to pin a shrine (Your account) and to place a main monument (team page) without
// standing there. Only the words typed are sent to OpenStreetMap.

const SEARCH_URL = 'https://nominatim.openstreetmap.org/search';

/** Turns an OpenStreetMap result into { lat, lon, label, city, address }. */
function toPlace(r) {
  const a = r.address || {};
  const city = a.city || a.town || a.village || a.hamlet || a.municipality || a.county || '';
  const street = [a.house_number, a.road || a.pedestrian || a.footway || a.path].filter(Boolean).join(' ');
  const address = [street || a.amenity || a.building || r.name || '', a.postcode].filter(Boolean).join(', ');
  return { lat: Number(r.lat), lon: Number(r.lon), label: r.display_name, city, address };
}

/** Searches OpenStreetMap for up to 5 places matching the text. */
export async function searchPlaces(text) {
  const url = `${SEARCH_URL}?format=jsonv2&addressdetails=1&limit=5&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  return (await res.json()).map(toPlace).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
}

/**
 * A search box with results. onPick(place) is called with the place chosen.
 * Returns the element to put on the page.
 */
export function placeSearchBox({ label = 'Type a location', placeholder = 'Street address or place name', button = 'Find', onPick }) {
  const box = document.createElement('div');
  box.className = 'place-search';
  const id = `place-${Math.random().toString(36).slice(2, 8)}`;
  box.innerHTML = `
    <label for="${id}">${label}</label>
    <div class="row place-search-row">
      <input type="search" id="${id}" maxlength="200" autocomplete="street-address" enterkeyhint="search">
      <button type="button">${button}</button>
    </div>
    <p class="small muted place-search-note" hidden></p>
    <div class="place-results"></div>`;
  const input = box.querySelector('input');
  input.placeholder = placeholder;
  const go = box.querySelector('button');
  const note = box.querySelector('.place-search-note');
  const results = box.querySelector('.place-results');
  const say = (text) => { note.textContent = text; note.hidden = !text; };

  async function run() {
    const text = input.value.trim();
    results.replaceChildren();
    if (text.length < 3) { say('Type at least a few letters of the address or place.'); return; }
    go.disabled = true;
    say('Searching...');
    try {
      const places = await searchPlaces(text);
      if (!places.length) { say('Nothing found. Try adding the city, or a nearby street.'); return; }
      say(places.length > 1 ? 'Pick the right one:' : '');
      for (const p of places) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'place-result';
        b.textContent = p.label;
        b.addEventListener('click', () => {
          results.replaceChildren();
          say(`Chosen: ${p.label}`);
          onPick(p);
        });
        results.appendChild(b);
      }
      if (places.length === 1) results.firstChild.focus();
    } catch {
      say('Couldn’t search right now. Check your connection and try again.');
    } finally {
      go.disabled = false;
    }
  }
  go.addEventListener('click', run);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
  return box;
}
