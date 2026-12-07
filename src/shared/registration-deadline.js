import { localToUtc } from '../core/time.js';

export function registrationDeadlineCloseAt(deadline, timezone) {
  const nextDay = new Date(`${deadline}T00:00:00.000Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return localToUtc(`${nextDay.toISOString().slice(0, 10)}T00:00`, timezone);
}

export function formatRegistrationDeadline(deadline, locale) {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${deadline}T12:00:00.000Z`));
}
