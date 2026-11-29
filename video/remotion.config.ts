import { Config } from '@remotion/cli/config';

// H.264 in a yuv420p MP4 plays everywhere: the website's <video>, YouTube and social networks.
// CRF 16 keeps the thin lines and small type of the interface clean on the flat backgrounds.
Config.setVideoImageFormat('png');
Config.setCodec('h264');
Config.setPixelFormat('yuv420p');
Config.setCrf(16);
Config.setColorSpace('bt709');
Config.setConcurrency(Number(process.env.REMOTION_CONCURRENCY) || null);
// A preinstalled Chrome Headless Shell instead of Remotion's download, for machines without access to it.
if (process.env.REMOTION_BROWSER_EXECUTABLE) {
	Config.setBrowserExecutable(process.env.REMOTION_BROWSER_EXECUTABLE);
}
