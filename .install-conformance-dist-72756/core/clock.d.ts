export type Clock = () => Date;
export declare function clockNow(clock: Clock | Date | number | string | undefined): Date;
export declare function utcSeconds(clock?: Clock | Date | number | string): string;
