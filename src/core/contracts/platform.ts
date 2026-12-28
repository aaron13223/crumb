/** @fileoverview Clock, settings and shared types of the core. */

/** Source of the present time. Tests pass a fixed one. */
export interface Clock {
  now(): Date;
}

/** Settings that core code uses. */
export interface Settings {
  /** IANA name, used when a call sends no offset or day. */
  readonly timezone: string;
  readonly glassMl: number;
  readonly bottleMl: number;
}

/** The default settings. */
export const DEFAULT_SETTINGS: Settings = {
  timezone: 'Asia/Kolkata',
  glassMl: 250,
  bottleMl: 1000,
};
