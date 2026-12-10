// Distance to items. The renter's position stays on this device and is never sent anywhere.
// Items carry only the centre of a ~500 m square (see supabase/014_item_area.sql).
import { t, locale } from './i18n.js?v=26';

let pos = null; // renter's position, in memory only
export const myPos = () => pos;

// Centre of the ~500 x 500 m square around a point.
export const coarse = ({ lat, lng }) => ({
  lat: Number(((Math.floor(lat / 0.005) + 0.5) * 0.005).toFixed(4)),
  lng: Number(((Math.floor(lng / 0.01) + 0.5) * 0.01).toFixed(4)),
});
export const inTallinn = ({ lat, lng }) => lat >= 59.2 && lat <= 59.7 && lng >= 24.2 && lng <= 25.4;

export function locate() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('no geolocation')); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), reject,
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60000 });
  });
}
export const locateError = (err) => t(err?.code === 1 ? 'Location is off. Allow it for ShareShelf in your browser settings.' : 'Could not find your location. Please try again.');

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
