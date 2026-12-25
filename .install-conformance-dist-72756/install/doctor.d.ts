import type { DoctorDependencies, DoctorEvaluation, DoctorOptions, DoctorResult } from "./types.js";
export declare function doctorEvaluation(options?: DoctorOptions, supplied?: DoctorDependencies): Promise<DoctorEvaluation>;
export declare function doctor(options?: DoctorOptions, supplied?: DoctorDependencies): Promise<DoctorResult>;
