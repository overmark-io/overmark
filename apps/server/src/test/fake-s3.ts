import { createHash, createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// An in-process S3 fake for tests (screenshots design §10.2): path-style and virtual-hosted
// (`<bucket>.localhost:<port>`) PUT, GET, HEAD and DELETE of objects kept in a Map. It verifies
// Signature Version 4 itself with node:crypto, from the canonical-request rules (never with
// aws4fetch), and the payload hash. Faults can be injected: answer 500, hang, or reset.

export interface FakeS3Object {
  body: Buffer;
  contentType: string;
}

export interface FakeS3 {
  /** `http://localhost:<port>` (use it as S3_ENDPOINT). */
  endpoint: string;
  port: number;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Objects by key (without the bucket), prefix included. */
  objects: Map<string, FakeS3Object>;
  /** Every request seen: method and path (no query). */
  requests: { method: string; host: string; path: string; status: number }[];
  /** The next `n` requests answer 500 InternalError. */
  failNext(n: number): void;
  /** The next `n` requests hang `ms` before answering normally. */
  hangNext(n: number, ms: number): void;
  /** The next `n` requests have their socket destroyed. */
  resetNext(n: number): void;
  /** Every request with this method answers 403 AccessDenied (null: none); a bucket policy. */
  refuse(method: string | null): void;
  close(): Promise<void>;
}

const xml = (code: string, message: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`;

const hmac = (key: Buffer | string, data: string) =>
  createHmac("sha256", key).update(data).digest();
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** RFC 3986 encoding of each path segment, as S3 canonicalises a path (no double encoding). */
function canonicalPath(rawPath: string): string {
  return rawPath
    .split("/")
    .map((s) =>
      encodeURIComponent(decodeURIComponent(s)).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
}

function canonicalQuery(search: URLSearchParams): string {
  const enc = (s: string) =>
    encodeURIComponent(s).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  return [...search]
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

/** Whether the request's Authorization header is a valid SigV4 signature over it. */
function verify(
  req: IncomingMessage,
  url: URL,
  body: Buffer,
  creds: { accessKeyId: string; secretAccessKey: string },
): "ok" | "SignatureDoesNotMatch" | "InvalidAccessKeyId" | "XAmzContentSHA256Mismatch" {
  const auth = req.headers.authorization ?? "";
  const m =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(
      auth,
    );
  if (!m) return "SignatureDoesNotMatch";
  const [, keyId, date, region, signedHeaders, signature] = m as unknown as string[];
  if (keyId !== creds.accessKeyId) return "InvalidAccessKeyId";
  const amzDate = String(req.headers["x-amz-date"] ?? "");
  if (!amzDate.startsWith(date as string)) return "SignatureDoesNotMatch";
  const payloadHash = String(req.headers["x-amz-content-sha256"] ?? "");
  if (payloadHash !== "UNSIGNED-PAYLOAD" && payloadHash !== sha256(body)) {
    return "XAmzContentSHA256Mismatch";
  }
  const names = (signedHeaders as string).split(";");
  if (!names.includes("host") || !names.includes("x-amz-date")) return "SignatureDoesNotMatch";
  const canonicalHeaders = names
    .map(
      (n) =>
        `${n}:${String(req.headers[n] ?? "")
          .trim()
          .replace(/\s+/g, " ")}\n`,
    )
    .join("");
  const canonical = [
    req.method,
    canonicalPath(url.pathname),
    canonicalQuery(url.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${date}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  let key = hmac(`AWS4${creds.secretAccessKey}`, date as string);
  key = hmac(key, region as string);
  key = hmac(key, "s3");
  key = hmac(key, "aws4_request");
  const expected = createHmac("sha256", key).update(stringToSign).digest("hex");
  return expected === signature ? "ok" : "SignatureDoesNotMatch";
}

export async function startFakeS3(
  options: { bucket?: string; accessKeyId?: string; secretAccessKey?: string } = {},
): Promise<FakeS3> {
  const bucket = options.bucket ?? "overmark-test";
  const creds = {
    accessKeyId: options.accessKeyId ?? "AKIAFAKEFAKEFAKE",
    secretAccessKey: options.secretAccessKey ?? "fake-secret-key-for-tests",
  };
  const objects = new Map<string, FakeS3Object>();
  const requests: FakeS3["requests"] = [];
  let fail = 0;
  let hang = { n: 0, ms: 0 };
  let reset = 0;
  let refused: string | null = null;

  const answer = (
    res: ServerResponse,
    info: { method: string; host: string; path: string },
    status: number,
    body?: string | Buffer,
    headers: Record<string, string> = {},
  ) => {
    requests.push({ ...info, status });
    res.writeHead(status, headers);
    res.end(body);
  };

  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const host = String(req.headers.host ?? "");
    const url = new URL(req.url ?? "/", `http://${host}`);
    const info = { method: req.method ?? "", host, path: url.pathname };
    if (reset > 0) {
      reset--;
      requests.push({ ...info, status: 0 });
      req.socket.destroy();
      return;
    }
    if (hang.n > 0) {
      hang = { n: hang.n - 1, ms: hang.ms };
      await new Promise((r) => setTimeout(r, hang.ms));
    }
    if (refused === req.method) {
      return answer(res, info, 403, xml("AccessDenied", "policy"), {
        "content-type": "application/xml",
      });
    }
    if (fail > 0) {
      fail--;
      return answer(res, info, 500, xml("InternalError", "injected"), {
        "content-type": "application/xml",
      });
    }
    const verdict = verify(req, url, body, creds);
    if (verdict !== "ok") {
      return answer(
        res,
        info,
        verdict === "XAmzContentSHA256Mismatch" ? 400 : 403,
        xml(verdict, "refused"),
        {
          "content-type": "application/xml",
        },
      );
    }
    // Virtual-hosted: <bucket>.localhost:<port>; else path style /<bucket>/<key>.
    const hostname = host.split(":")[0] ?? "";
    let reqBucket: string;
    let key: string;
    if (hostname.endsWith(".localhost")) {
      reqBucket = hostname.slice(0, -".localhost".length);
      key = decodeURIComponent(url.pathname.slice(1));
    } else {
      const [, b = "", ...rest] = url.pathname.split("/");
      reqBucket = decodeURIComponent(b);
      key = rest.map(decodeURIComponent).join("/");
    }
    if (reqBucket !== bucket) {
      return answer(res, info, 404, xml("NoSuchBucket", "no such bucket"), {
        "content-type": "application/xml",
      });
    }
    switch (req.method) {
      case "PUT":
        objects.set(key, {
          body,
          contentType: String(req.headers["content-type"] ?? "application/octet-stream"),
        });
        return answer(res, info, 200, "", { etag: `"${sha256(body)}"` });
      case "GET":
      case "HEAD": {
        const found = objects.get(key);
        if (!found) {
          return answer(res, info, 404, xml("NoSuchKey", "no such key"), {
            "content-type": "application/xml",
          });
        }
        return answer(res, info, 200, req.method === "GET" ? found.body : undefined, {
          "content-type": found.contentType,
          "content-length": String(found.body.length),
        });
      }
      case "DELETE":
        objects.delete(key);
        return answer(res, info, 204);
      default:
        return answer(res, info, 405, xml("MethodNotAllowed", "no"));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "::", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    endpoint: `http://localhost:${port}`,
    port,
    bucket,
    ...creds,
    objects,
    requests,
    failNext: (n) => {
      fail = n;
    },
    hangNext: (n, ms) => {
      hang = { n, ms };
    },
    resetNext: (n) => {
      reset = n;
    },
    refuse: (method) => {
      refused = method;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
