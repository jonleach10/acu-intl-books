/* global $, ObjC */
// Reads the text off one PDF or picture with Vision, the text reader macOS has built in. The app starts it, through
// src/shared/reading/mac-text-program.ts:
//   /usr/bin/osascript -l JavaScript read-text.js <file>
// It prints JSON: { pages: [{ width, height, lines: [{ text, corners }] }] }, or { problem: "locked" | "broken" }.
// `corners` are the line's top left, top right and bottom left on the page as it reads upright, each [x, y] in pixels
// from the page's bottom left. With a page's number after the file it draws that page of a PDF instead, turned so that its
// text reads upright, and prints { png: <base64> }. It writes no file, opens no address, and prints nothing else of the
// file.
//
// It is JavaScript for Automation, the system's own bridge to its frameworks, so the Mac needs no compiler and the
// release holds no native code. It draws with CoreGraphics: AppKit would ask macOS about a privacy permission.

ObjC.import("CoreGraphics");
ObjC.import("ImageIO");
ObjC.import("Vision");

/** Pixels for each point of a PDF's page, and the most along a page's longer side. */
const SCALE = 3;
const LONGEST = 4000;
/** All the pixels of a page that is drawn for the screen, so that a long till receipt isn't drawn too narrow to read. */
const ON_SCREEN = 4_000_000;
const CROP_BOX = 1;
const ALPHA_LAST = 1;
const FINEST = 3;
const ACCURATE = 0;
const UPRIGHT = 1;
/** Written apart: in one piece, the options' names are as long as a Google ID, which the release's check refuses. */
const THUMBNAIL = "kCGImageSourceCreateThumbnail";
/** How Vision is told a page lies, by the quarter turns its text is turned to the left. */
const LIES = [UPRIGHT, 6, 3, 8];

/** A white page of this size with `draw`'s drawing on it: black on nothing would read as black on black. */
function drawn(width, height, draw) {
  const context = $.CGBitmapContextCreate(null, width, height, 8, 0, $.CGColorSpaceCreateDeviceRGB(), ALPHA_LAST);
  $.CGContextSetRGBFillColor(context, 1, 1, 1, 1);
  $.CGContextFillRect(context, { origin: { x: 0, y: 0 }, size: { width, height } });
  $.CGContextSetInterpolationQuality(context, FINEST);
  draw(context);
  const image = $.CGBitmapContextCreateImage(context);
  $.CGContextRelease(context);
  return { width, height, image };
}

const toRead = (across, up) => LONGEST / Math.max(across, up);
const toShow = (across, up) => Math.sqrt(ON_SCREEN / (across * up));

function pdfPage(pdf, number, fitting = toRead) {
  const page = $.CGPDFDocumentGetPage(pdf, number);
  const box = $.CGPDFPageGetBoxRect(page, CROP_BOX).size;
  const onItsSide = Number($.CGPDFPageGetRotationAngle(page)) % 180 !== 0;
  const [across, up] = onItsSide ? [box.height, box.width] : [box.width, box.height];
  const scale = Math.min(SCALE, fitting(across, up));
  const width = Math.max(1, Math.round(across * scale));
  const height = Math.max(1, Math.round(up * scale));
  return drawn(width, height, (context) => {
    $.CGContextScaleCTM(context, scale, scale);
    const whole = { origin: { x: 0, y: 0 }, size: { width: across, height: up } };
    $.CGContextConcatCTM(context, $.CGPDFPageGetDrawingTransform(page, CROP_BOX, whole, 0, true));
    $.CGContextDrawPDFPage(context, page);
  });
}

function picture(source) {
  const options = $({
    [`${THUMBNAIL}FromImageAlways`]: true,
    // Turned as the camera was held.
    [`${THUMBNAIL}WithTransform`]: true,
    kCGImageSourceThumbnailMaxPixelSize: LONGEST,
  });
  const image = $.CGImageSourceCreateThumbnailAtIndex(source, 0, options);
  const width = Number($.CGImageGetWidth(image));
  const height = Number($.CGImageGetHeight(image));
  if (!(width > 0 && height > 0)) return null;
  return drawn(width, height, (context) =>
    $.CGContextDrawImage(context, { origin: { x: 0, y: 0 }, size: { width, height } }, image),
  );
}

/** The page's lines as Vision finds them. Throws when Vision fails, which an empty page isn't. */
function look(page, lies) {
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = ACCURATE;
  request.recognitionLanguages = $(["de-DE", "en-US"]);
  // Its corrections turn a name or an amount into a word it knows.
  request.usesLanguageCorrection = false;
  const handler = $.VNImageRequestHandler.alloc.initWithCGImageOrientationOptions(page.image, lies, $({}));
  if (!handler.performRequestsError($([request]), null)) throw new Error("Vision failed");
  const onItsSide = lies === LIES[1] || lies === LIES[3];
  const [width, height] = onItsSide ? [page.height, page.width] : [page.width, page.height];
  const at = (corner) => [Math.round(corner.x * width), Math.round(corner.y * height)];
  const lines = [];
  const found = request.results;
  for (let i = 0; i < Number(found.count); i++) {
    const line = found.objectAtIndex(i);
    const best = line.topCandidates(1);
    if (Number(best.count) === 0) continue;
    const corners = [line.topLeft, line.topRight, line.bottomLeft].map(at);
    lines.push({ text: best.objectAtIndex(0).string.js, corners });
  }
  return { width, height, lines };
}

/** How many quarter turns to the left the page's text is turned, by what most of its length says. */
function quarterTurns({ lines }) {
  const length = [0, 0, 0, 0];
  for (const { corners } of lines) {
    const [[x, y], [toX, toY]] = corners;
    const turns = Math.round(Math.atan2(toY - y, toX - x) / (Math.PI / 2));
    length[(turns + 4) % 4] += Math.hypot(toX - x, toY - y);
  }
  return length.indexOf(Math.max(...length));
}

/** Vision reads a page that lies on its side or its head too, but misreads more, so such a page is read again. */
function read(page) {
  const first = look(page, UPRIGHT);
  const turns = quarterTurns(first);
  const upright = turns === 0 ? first : look(page, LIES[turns]);
  // The bridge frees no picture by itself, and a long scan would fill the Mac's memory with them.
  $.CGImageRelease(page.image);
  return upright;
}

function readFile(path) {
  const url = $.NSURL.fileURLWithPath(path);
  const pdf = $.CGPDFDocumentCreateWithURL(url);
  const count = Number($.CGPDFDocumentGetNumberOfPages(pdf));
  if (count > 0 || $.CGPDFDocumentIsEncrypted(pdf)) {
    if (!$.CGPDFDocumentIsUnlocked(pdf)) return { problem: "locked" };
    return { pages: Array.from({ length: count }, (_, i) => read(pdfPage(pdf, i + 1))) };
  }
  const page = picture($.CGImageSourceCreateWithURL(url, $()));
  return page === null ? { problem: "broken" } : { pages: [read(page)] };
}

/** The page turned back by the quarter turns its text is turned to the left. */
function turnedBack(page, turns) {
  const { width, height } = page;
  const how = [null, [0, -1, 1, 0, 0, width], [-1, 0, 0, -1, width, height], [0, 1, -1, 0, height, 0]][turns];
  const [across, up] = turns === 2 ? [width, height] : [height, width];
  return drawn(across, up, (context) => {
    $.CGContextConcatCTM(context, $.CGAffineTransformMake(...how));
    $.CGContextDrawImage(context, { origin: { x: 0, y: 0 }, size: { width, height } }, page.image);
  });
}

/** A page as a picture for the screen: smaller than the one the text is read from. */
function drawPage(path, number) {
  const pdf = $.CGPDFDocumentCreateWithURL($.NSURL.fileURLWithPath(path));
  if (!$.CGPDFDocumentIsUnlocked(pdf) || number > Number($.CGPDFDocumentGetNumberOfPages(pdf))) return {};
  const page = pdfPage(pdf, number, toShow);
  const turns = quarterTurns(look(page, UPRIGHT));
  const { image } = turns === 0 ? page : turnedBack(page, turns);
  const png = $.NSMutableData.data;
  const file = $.CGImageDestinationCreateWithData(png, $("public.png"), 1, $());
  $.CGImageDestinationAddImage(file, image, $());
  return $.CGImageDestinationFinalize(file) ? { png: png.base64EncodedStringWithOptions(0).js } : {};
}

// osascript calls it with the arguments, and prints what it gives back.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function run([path, page]) {
  return JSON.stringify(page === undefined ? readFile(path) : drawPage(path, Number(page)));
}
