import type { DeliveryReceipt } from "../../delivery/types/delivery.interface";
import type { EntityDuration } from "../../entity/types/entity.interface";

/**
 * When a schedule enqueues its job: `every` so often, counted from
 * 1970-01-01T00:00:00Z, or at the minutes of a `cron` expression, in UTC.
 * @experimental
 */
export type ScheduleTiming =
	| {
			/** From one minute to 365 days, in whole seconds: `{ minutes: 5 }`. */
			readonly every: EntityDuration;
			readonly cron?: undefined;
	  }
	| {
			/** Minute, hour, day of month, month and day of week, in UTC: `"0 3 * * *"`. */
			readonly cron: string;
			readonly every?: undefined;
	  };

/** A schedule of `applicationOf({ schedules })`: a job, and when it is enqueued. @experimental */
export type ScheduleSettings = ScheduleTiming & {
	/** The job, a key of `jobs`. */
	readonly job: string;
	/**
	 * The input of every run, as JSON, checked when the application is
	 * declared. Required when a key of the input of the job is.
	 */
	readonly input?: Readonly<Record<string, unknown>>;
};

/** The `schedules` of `applicationOf`, by name. @experimental */
export type ScheduleCollection = Readonly<Record<string, ScheduleSettings>>;

/** How `describe` gives a schedule: as it is declared. @experimental */
export type ScheduleDescription = ScheduleSettings & {
	/** The application that declared it. */
	readonly from: string;
};

/** What `app.schedules.<name>` is. @experimental */
export interface ScheduleHandle {
	/**
	 * Enqueues the job now, with the input of the schedule, whatever its ticks:
	 * two calls are two runs.
	 */
	run(): Promise<DeliveryReceipt>;
}

/** `app.schedules`: what runs each schedule, by name. @internal */
export type ScheduleHandles<Schedules extends ScheduleCollection> = {
	readonly [Name in keyof Schedules]: ScheduleHandle;
};
