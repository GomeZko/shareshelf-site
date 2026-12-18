// Distance to items. The renter's position stays on this device and is never sent anywhere.
// Items carry only the centre of a ~500 m square (see supabase/014_item_area.sql).
import { t, locale } from './i18n.js?v=41';

let pos = null; // renter's position, in memory only
export const myPos = () => pos;

// Centre of the ~500 x 500 m square around a point.
export const coarse = ({ lat, lng }) => ({
  lat: Number(((Math.floor(lat / 0.005) + 0.5) * 0.005).toFixed(4)),
  lng: Number(((Math.floor(lng / 0.01) + 0.5) * 0.01).toFixed(4)),
});
export const inTallinn = ({ lat, lng }) => lat >= 59.2 && lat <= 59.7 && lng >= 24.2 && lng <= 25.4;

const ask = (opts) => new Promise((resolve, reject) => {
  navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), reject, opts);
});
// A quick network-based position first; some Android phones only answer with GPS, so ask again with it.
export async function locate() {
  if (!navigator.geolocation) throw Object.assign(new Error('no geolocation'), { code: 2 });
  try {
    return await ask({ enableHighAccuracy: false, timeout: 10000, maximumAge: 10 * 60000 });
  } catch (err) {
    if (err?.code === 1) throw err;
    return ask({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  }
}
// 1 = blocked (by the site permission or by the phone's own settings), 2 = no position, 3 = too slow.
export const locateError = (err) => t(
  err?.code === 1 ? 'Location is blocked. Check two places: the site permission in your browser, and Location Services for your browser in the phone settings.'
  : err?.code === 3 ? 'Finding your location took too long. Please try again.'
  : 'Your phone could not find your location. Turn on Location Services (GPS) and try again.');
// Far from Tallinn centre? Then every distance will look huge, so say why.
export const farAway = () => !!pos && distanceKm({ area_lat: 59.437, area_lng: 24.7536 }) > 40;

// 'ss-near': '1' = the phone's location, 'home' = the home district from the profile.
const remember = (how) => { try { how ? localStorage.setItem('ss-near', how) : localStorage.removeItem('ss-near'); } catch { /* private mode */ } };
export async function turnOn() { pos = await locate(); remember('1'); }
export function turnOff() { pos = null; remember(null); }
// No location from the phone: measure from the centre of the person's home district instead.
export function useDistrict(district) {
  const c = DISTRICT_CENTRES[district];
  if (!c) return false;
  pos = { lat: c[0], lng: c[1], approx: true };
  remember('home');
  return true;
}
export const fromHome = () => !!pos?.approx;
// If the person turned distances on before and the browser still allows it, find them again without asking.
export async function restore(homeDistrict) {
  if (pos) return true;
  try {
    const how = localStorage.getItem('ss-near');
    if (how === 'home') return useDistrict(homeDistrict);
    if (how !== '1') return false;
    if ((await navigator.permissions.query({ name: 'geolocation' })).state !== 'granted') return false;
    pos = await locate();
    return true;
  } catch { return false; }
}

// Rough centres of Tallinn districts. An item without its own place on the map is
// measured to the centre of its district, so "Nearby" still gives an idea of distance.
const DISTRICT_CENTRES = {
  'Kesklinn': [59.4370, 24.7536], 'Põhja-Tallinn': [59.4500, 24.7100], 'Kristiine': [59.4250, 24.7150],
  'Mustamäe': [59.4040, 24.6900], 'Haabersti': [59.4280, 24.6400], 'Nõmme': [59.3800, 24.6800],
  'Lasnamäe': [59.4330, 24.8400], 'Pirita': [59.4700, 24.8300],
};
const placeOf = (item) => item.area_lat != null && item.area_lng != null ? [item.area_lat, item.area_lng, true] : DISTRICT_CENTRES[item.district] ? [...DISTRICT_CENTRES[item.district], false] : null;
const km = (a, b) => {
  const rad = Math.PI / 180;
  const h = Math.sin((b[0] - a[0]) * rad / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin((b[1] - a[1]) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
// Kilometres in a straight line, or null when either place is unknown.
export function distanceKm(item) {
  const p = placeOf(item);
  if (!pos || !p) return null;
  return km([pos.lat, pos.lng], p);
}
// "less than 1 km" only when the owner marked the place; a district centre gives whole kilometres.
export function distanceText(item) {
  const d = distanceKm(item);
  if (d === null) return '';
  const exact = placeOf(item)[2] && !pos.approx;
  if (exact && d < 1) return t('less than 1 km');
  const n = exact ? (d < 10 ? Math.round(d * 2) / 2 : Math.round(d)) : Math.max(1, Math.round(d));
  return t('≈ {n} km', { n: new Intl.NumberFormat(locale()).format(n) });
}
