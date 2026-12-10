/** A refused API call: the HTTP status, a stable code and a message for the caller. */
export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string
	) {
		super(message);
	}
}
