import { Router } from 'express';

export const timeRouter = Router();

const APP_TIME_ZONE = process.env.APP_TIME_ZONE || 'Asia/Riyadh';

export function getAppCurrentTime() {
  const now = new Date();
  let localDateStr = '';
  let localTimeStr = '';
  try {
    const formatterDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    localDateStr = formatterDate.format(now); // YYYY-MM-DD

    const formatterTime = new Intl.DateTimeFormat('en-GB', {
      timeZone: APP_TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    localTimeStr = formatterTime.format(now);
  } catch {
    localDateStr = now.toISOString().slice(0, 10);
    localTimeStr = now.toISOString().slice(11, 19);
  }

  return {
    iso: now.toISOString(),
    epoch: now.getTime(),
    timeZone: APP_TIME_ZONE,
    localDate: localDateStr,
    localTime: localTimeStr,
  };
}

timeRouter.get('/', (_req, res) => {
  res.json(getAppCurrentTime());
});
