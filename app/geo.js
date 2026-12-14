// Distance to items. The renter's position stays on this device and is never sent anywhere.
// Items carry only the centre of a ~500 m square (see supabase/014_item_area.sql).
import { t, locale } from './i18n.js?v=32';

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

const remember = (on) => { try { on ? localStorage.setItem('ss-near', '1') : localStorage.removeItem('ss-near'); } catch { /* private mode */ } };
export async function turnOn() { pos = await locate(); remember(true); }
export function turnOff() { pos = null; remember(false); }
// If the person turned distances on before and the browser still allows it, find them again without asking.
export async function restore() {
  if (pos) return true;
  try {
    if (localStorage.getItem('ss-near') !== '1') return false;
    if ((await navigator.permissions.query({ name: 'geolocation' })).state !== 'granted') return false;
    pos = await locate();
    return true;
  } catch { return false; }
}

// Kilometres in a straight line, or null when either place is unknown.
export function distanceKm(item) {
  if (!pos || item.area_lat == null || item.area_lng == null) return null;
  const rad = Math.PI / 180;
  const a = Math.sin((item.area_lat - pos.lat) * rad / 2) ** 2
    + Math.cos(pos.lat * rad) * Math.cos(item.area_lat * rad) * Math.sin((item.area_lng - pos.lng) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}
export function distanceText(item) {
  const km = distanceKm(item);
  if (km === null) return '';
  if (km < 1) return t('less than 1 km');
  return t('≈ {n} km', { n: new Intl.NumberFormat(locale()).format(km < 10 ? Math.round(km * 2) / 2 : Math.round(km)) });
}
