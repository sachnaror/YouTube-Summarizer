const youtubeDlExec = require("youtube-dl-exec");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const isNetlifyProductionFunction =
  process.env.LAMBDA_TASK_ROOT && process.platform === "linux" && !process.env.NETLIFY_LOCAL;

const YT_DLP_PATH = path.join(
  isNetlifyProductionFunction ? process.env.LAMBDA_TASK_ROOT : process.cwd(),
  ...(isNetlifyProductionFunction
    ? ["netlify", "bin"]
    : ["node_modules", "youtube-dl-exec", "bin"]),
  process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp"
);
const youtubeDl = youtubeDlExec.create(YT_DLP_PATH);

const OPENAI_API_URL = "https://api.openai.com/v1/responses";
const OPENAI_TRANSCRIPTION_URL = "https://api.openai.com/v1/audio/transcriptions";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const OPENAI_TRANSCRIPTION_MODEL =
  process.env.OPENAI_TRANSCRIPTION_MODEL || "gpt-4o-mini-transcribe";
const MAX_AUDIO_BYTES = 24 * 1024 * 1024;

const transcriptUrls = (videoId) => [
  `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&fmt=json3`,
  `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en-US&fmt=json3`,
  `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en-GB&fmt=json3`,
];

const json = (statusCode, body) => ({
  statusCode,
  headers: {
    "Content-Type": "application/json",
  },
  body: JSON.stringify(body),
});

const decodeHtml = (value) =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

const extractTranscriptText = (transcript) => {
  if (!Array.isArray(transcript.events)) return "";

  return transcript.events
    .flatMap((event) => event.segs || [])
    .map((segment) => segment.utf8 || "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
};

const captionTrackUrls = async (videoId) => {
  const response = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (compatible; YouTubeSummarizer/1.0; +https://summarizer-yt.netlify.app)",
    },
  });

  if (!response.ok) return [];

  const html = await response.text();
  const match = html.match(/"captionTracks":(\[.*?\])/);
  if (!match) return [];

  try {
    const tracks = JSON.parse(match[1]);
    return tracks
      .filter((track) => track.baseUrl)
      .sort((a, b) => {
        const aEnglish = a.languageCode?.startsWith("en") ? 0 : 1;
        const bEnglish = b.languageCode?.startsWith("en") ? 0 : 1;
        return aEnglish - bEnglish;
      })
      .flatMap((track) => {
        const baseUrl = track.baseUrl.replace(/\\u0026/g, "&");
        const urls = [];
        const original = new URL(baseUrl);
        original.searchParams.set("fmt", "json3");
        urls.push(original.toString());

        if (!track.languageCode?.startsWith("en") && track.isTranslatable) {
          const translated = new URL(baseUrl);
          translated.searchParams.set("fmt", "json3");
          translated.searchParams.set("tlang", "en");
          urls.unshift(translated.toString());
        }

        return urls;
      });
  } catch {
    return [];
  }
};

const fetchTranscript = async (videoId) => {
  const urls = [...(await captionTrackUrls(videoId)), ...transcriptUrls(videoId)];

  for (const url of urls) {
    const response = await fetch(url);
    if (!response.ok) continue;

    const text = await response.text();
    if (!text.trim()) continue;

    try {
      const transcript = extractTranscriptText(JSON.parse(text));
      if (transcript) return decodeHtml(transcript);
    } catch {
      continue;
    }
  }

  throw new Error("No usable transcript found for this video");
};

const mimeTypeForExtension = (extension = "") => {
  if (extension === "webm") return "audio/webm";
  if (extension === "m4a" || extension === "mp4") return "audio/mp4";
  if (extension === "mp3") return "audio/mpeg";
  if (extension === "ogg" || extension === "opus") return "audio/ogg";
  return "audio/webm";
};

const fetchAudioBuffer = async (videoId) => {
  const basePath = path.join(os.tmpdir(), `youtube-${videoId}-${Date.now()}`);
  const outputTemplate = `${basePath}.%(ext)s`;
  const cookiesPath = path.join(os.tmpdir(), `youtube-cookies-${Date.now()}.txt`);
  const cookieFlags = {};

  const encodedCookies =
    process.env.YOUTUBE_COOKIES_GZIP_BASE64 || process.env.YOUTUBE_COOKIES_BASE64;

  if (encodedCookies) {
    const cookieBuffer = Buffer.from(encodedCookies, "base64");
    const cookieText = process.env.YOUTUBE_COOKIES_GZIP_BASE64
      ? zlib.gunzipSync(cookieBuffer).toString("utf8")
      : cookieBuffer.toString("utf8");

    fs.writeFileSync(cookiesPath, cookieText);
    cookieFlags.cookies = cookiesPath;
  }

  try {
    await youtubeDl(`https://www.youtube.com/watch?v=${videoId}`, {
      output: outputTemplate,
      noWarnings: true,
      noCheckCertificates: true,
      format:
        "bestaudio[filesize<24M]/bestaudio[filesize_approx<24M]/bestaudio/best",
      ...cookieFlags,
    });
  } catch (error) {
    const message = error.stderr || error.message || "";
    if (message.includes("Sign in to confirm") || message.includes("not a bot")) {
      if (encodedCookies) {
        throw new Error(
          "YouTube rejected the provided cookies. Re-export fresh YouTube cookies while signed in, update YOUTUBE_COOKIES_GZIP_BASE64 or YOUTUBE_COOKIES_BASE64, and redeploy."
        );
      }

      throw new Error(
        "YouTube blocked audio extraction. Add YOUTUBE_COOKIES_BASE64 to Netlify environment variables."
      );
    }

    throw error;
  } finally {
    if (fs.existsSync(cookiesPath)) fs.unlinkSync(cookiesPath);
  }

  const audioPath = fs
    .readdirSync(os.tmpdir())
    .map((file) => path.join(os.tmpdir(), file))
    .find((file) => file.startsWith(`${basePath}.`));

  if (!audioPath) throw new Error("No downloadable audio stream found");

  const audio = fs.readFileSync(audioPath);
  fs.unlinkSync(audioPath);

  if (!audio.length) throw new Error("Downloaded audio was empty");
  if (audio.length > MAX_AUDIO_BYTES)
    throw new Error("Audio is too large to transcribe in this Netlify Function");

  const extension = path.extname(audioPath).slice(1) || "webm";

  return {
    audio,
    filename: `youtube-${videoId}.${extension}`,
    mimeType: mimeTypeForExtension(extension),
  };
};

const transcribeAudio = async (videoId) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");

  const { audio, filename, mimeType } = await fetchAudioBuffer(videoId);
  const formData = new FormData();
  formData.append("model", OPENAI_TRANSCRIPTION_MODEL);
  formData.append("file", new Blob([audio], { type: mimeType }), filename);

  const response = await fetch(OPENAI_TRANSCRIPTION_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    body: formData,
  });

  const data = await response.json();
  if (!response.ok) {
    const message = data.error?.message || "OpenAI transcription request failed";
    throw new Error(message);
  }

  if (!data.text) throw new Error("OpenAI returned an empty transcription");
  return data.text.trim();
};

const extractResponseText = (data) => {
  if (data.output_text) return data.output_text;

  return (data.output || [])
    .flatMap((item) => item.content || [])
    .map((content) => content.text || "")
    .join("")
    .trim();
};

const summarize = async (transcript) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");

  const response = await fetch(OPENAI_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      input: [
        {
          role: "system",
          content:
            "Summarize YouTube transcripts clearly and concisely for a general audience. Always write the final summary in English, translating transcript content when needed.",
        },
        {
          role: "user",
          content:
            "Summarize this YouTube video transcript in exactly 10 numbered points. Keep each point compact and useful. Write the answer in English even if the transcript is in another language.\n\nTranscript:\n" +
            transcript.slice(0, 60000),
        },
      ],
    }),
  });

  const data = await response.json();
  if (!response.ok) {
    const message = data.error?.message || "OpenAI request failed";
    throw new Error(message);
  }

  const outputText = extractResponseText(data);
  if (!outputText) throw new Error("OpenAI returned an empty summary");
  return outputText.trim();
};

exports.handler = async (event) => {
  const videoId = event.queryStringParameters?.v;
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId || "")) {
    return json(400, { data: "Invalid Video Id", error: true });
  }

  try {
    let transcript;

    try {
      transcript = await fetchTranscript(videoId);
    } catch (captionError) {
      console.warn(captionError);
      transcript = await transcribeAudio(videoId);
    }

    const summary = await summarize(transcript);
    return json(200, { data: summary, error: false });
  } catch (error) {
    console.error(error);
    const statusCode =
      error.message.includes("transcript") ||
      error.message.includes("audio") ||
      error.message.includes("transcribe") ||
      error.message.includes("YouTube") ||
      error.message.includes("cookies")
        ? 422
        : 500;

    return json(statusCode, {
      data: error.message || "Unable to Summarize the video",
      error: true,
    });
  }
};
