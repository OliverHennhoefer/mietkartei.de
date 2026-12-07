import { HOSTED } from '$app/env/private';
import homepage from '../../../../../website/.well-known/security.txt?raw';
import type { RequestHandler } from './$types';

// RFC 9116, public like all of /.well-known (see hooks.server.ts). The homepage's file is the one
// source of contact, policy and Expires, whose date the homepage build checks; this answer only
// swaps its Canonical for the address it was fetched from. app.mietkartei.de and the demo name
// themselves. A self-hosted instance leaves Canonical out, as its address is not the project's;
// reports on the code still reach the project.
export const GET: RequestHandler = ({ url }) => {
	const canonical = HOSTED ? `Canonical: ${url.origin}/.well-known/security.txt\n` : '';
	return new Response(homepage.replace(/^Canonical: .*\n?/m, canonical), {
		headers: { 'Content-Type': 'text/plain; charset=utf-8' }
	});
};
