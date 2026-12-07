export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now(): Date {
    return new Date();
  },
};

export function fixedClock(iso: string): Clock {
  const frozen = new Date(iso);
  return {
    now(): Date {
      return new Date(frozen.getTime());
    },
  };
}
