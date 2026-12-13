import { describe, expect, it } from "vitest";
import { bucketUrl, objectUrl, s3Location, signS3Request } from "./s3";

// The AWS S3 documentation's "GET Object" example of Signature Version 4 (Authenticating
// Requests: Using the Authorization Header): a swap of the signing library must reproduce it.

describe("S3 request signing", () => {
  it("produces the published signature of the AWS GET example", async () => {
    const headers = await signS3Request(
      {
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        sessionToken: null,
        region: "us-east-1",
      },
      {
        method: "GET",
        url: "https://examplebucket.s3.amazonaws.com/test.txt",
        headers: { range: "bytes=0-9" },
        datetime: "20130524T000000Z",
        allHeaders: true,
      },
    );
    expect(headers.get("x-amz-content-sha256")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(headers.get("authorization")).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("hashes the payload instead of sending UNSIGNED-PAYLOAD", async () => {
    const headers = await signS3Request(
      { accessKeyId: "a", secretAccessKey: "b", sessionToken: "tok", region: "auto" },
      { method: "PUT", url: "https://x.example/b/k", body: new TextEncoder().encode("hello") },
    );
    expect(headers.get("x-amz-content-sha256")).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
    expect(headers.get("x-amz-security-token")).toBe("tok");
  });

  const base = {
    driver: "s3" as const,
    bucket: "shots",
    region: "eu-central-1",
    endpoint: null,
    accessKeyId: "a",
    secretAccessKey: "b",
    sessionToken: null,
    forcePathStyle: false,
    prefix: "",
  };

  it("builds URLs for AWS, custom endpoints, path style and prefixes", () => {
    expect(bucketUrl(base)).toBe("https://shots.s3.eu-central-1.amazonaws.com");
    expect(objectUrl(base, "screenshots/o/p/a.png")).toBe(
      "https://shots.s3.eu-central-1.amazonaws.com/screenshots/o/p/a.png",
    );
    const r2 = { ...base, region: "auto", endpoint: "https://acc.r2.cloudflarestorage.com" };
    expect(bucketUrl(r2)).toBe("https://shots.acc.r2.cloudflarestorage.com");
    const minio = { ...base, endpoint: "http://minio:9000", forcePathStyle: true, prefix: "om/" };
    expect(objectUrl(minio, "screenshots/o/p/a.webp")).toBe(
      "http://minio:9000/shots/om/screenshots/o/p/a.webp",
    );
    expect(s3Location(base)).toBe("shots at s3.eu-central-1.amazonaws.com");
    expect(s3Location(minio)).toBe("shots at minio:9000");
  });
});
