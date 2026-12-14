// Same-origin proxy for exercise GIFs: browsers loading static.exercisedb.dev
// directly fail (the app and server-side fetches work), so the admin serves them.
// Only that host and a plain file name are accepted, so this is not an open proxy.
const GIF_HOST = "https://static.exercisedb.dev/media/";
const FILE_NAME = /^[A-Za-z0-9_-]+\.gif$/;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  if (!FILE_NAME.test(file)) {
    return new Response("Bad request", { status: 400 });
  }

  const upstream = await fetch(`${GIF_HOST}${file}`, {
    next: { revalidate: 60 * 60 * 24 * 7 },
  });
  if (!upstream.ok || !upstream.body) {
    return new Response("Not found", { status: upstream.status || 502 });
  }

  return new Response(upstream.body, {
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "public, max-age=604800, immutable",
    },
  });
}
