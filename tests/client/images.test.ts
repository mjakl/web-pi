import { describe, expect, it, vi } from "vitest";
import { byId, click, flush, htmxEvent, mount, query } from "./helpers.ts";

// Attachments: what the picker, the clipboard and a drop may add, the chips
// and their removal, and the downscale a phone photo goes through.

async function load() {
  mount(
    '<div id="toasts"></div><form id="composer">' +
      '<input id="image-input" type="file" multiple>' +
      '<div id="image-previews" hidden></div>' +
      '<button type="button" id="attach-image"></button>' +
      '<div id="recalled-images" hidden></div></form>',
  );
  const { setUpImages } = await import("@web/client/images");
  const changed = vi.fn();
  return { images: setUpImages(changed), changed };
}

function image(name: string, bytes = 16, type = "image/png"): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

// Only the reported size matters for these limits, not the file contents.
const fullSize = 50 * 1024 * 1024;
function sizedFile(
  name: string,
  size: number,
  type = "application/octet-stream",
): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function chips(): HTMLElement[] {
  return [...byId("image-previews").querySelectorAll<HTMLElement>("img")];
}

function input(): HTMLInputElement {
  const element = byId("image-input");
  if (!(element instanceof HTMLInputElement)) throw new Error("no input");
  return element;
}

/** A canvas whose JPEG comes out at the size the test wants, or not at all. */
function fakeCanvas(jpegBytes: number | null): void {
  vi.stubGlobal("createImageBitmap", () =>
    Promise.resolve({ width: 4000, height: 2000, close: vi.fn() }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillStyle: "",
    fillRect: vi.fn(),
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    (callback) => {
      callback(
        jpegBytes === null
          ? null
          : new Blob([new Uint8Array(jpegBytes)], { type: "image/jpeg" }),
      );
    },
  );
}

describe("adding attachments", () => {
  it("keeps mixed attachments, previews images, and removes a file by its accessible name", async () => {
    const { images, changed } = await load();
    images.add([
      image("a.png"),
      new File(["x"], "<notes>.txt", { type: "text/plain" }),
    ]);
    await flush();
    expect(images.count()).toBe(2);
    expect(chips()).toHaveLength(1);
    expect(input().files?.length).toBe(2);
    expect(byId("image-previews").textContent).toContain("<notes>.txt");
    expect(byId("image-previews").querySelector("a")).toBeNull();
    click(query('[aria-label="Remove <notes>.txt"]'));
    expect(images.count()).toBe(1);
    expect(input().files?.[0]?.name).toBe("a.png");
    expect(byId("image-previews").hidden).toBe(false);
    expect(byId("composer").hasAttribute("data-has-images")).toBe(true);
    expect(changed).toHaveBeenCalled();
    expect(byId("toasts").textContent).toBe("");
  });

  it("shares the ten-attachment cap between images and other files", async () => {
    const { images } = await load();
    images.add(
      Array.from({ length: 11 }, (_, index) =>
        index % 2 === 0
          ? image(`${String(index)}.png`)
          : new File(["notes"], `${String(index)}.txt`),
      ),
    );
    await flush();
    expect(images.count()).toBe(10);
    expect(byId("toasts").textContent).toContain(
      "At most 10 attachments per message.",
    );
    images.add([image("more.png")]);
    await flush();
    expect(images.count()).toBe(10);
  });

  it("accepts a 50 MiB image and file together but not one more byte", async () => {
    const { images } = await load();
    images.add([sizedFile("full.gif", fullSize, "image/gif")]);
    await flush();
    images.add([sizedFile("full.zip", fullSize)]);
    await flush();
    expect(images.count()).toBe(2);
    expect(byId("toasts").textContent).toBe("");
    images.add([image("extra.png", 1)]);
    await flush();
    expect(images.count()).toBe(2);
    expect(input().files).toHaveLength(2);
    expect(byId("toasts").textContent).toContain("100 MiB");
  });

  it("refuses an opaque file over 50 MiB without attempting compression", async () => {
    const { images } = await load();
    const bitmap = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    const huge = sizedFile("huge.zip", fullSize + 1);
    images.add([huge]);
    await flush();
    expect(images.count()).toBe(0);
    expect(byId("toasts").textContent).toContain("50 MiB or smaller");
    expect(bitmap).not.toHaveBeenCalled();
  });

  it("refuses an image over 50 MiB", async () => {
    const { images } = await load();
    const huge = sizedFile("huge.gif", fullSize + 1, "image/gif");
    images.add([huge]);
    await flush();
    expect(images.count()).toBe(0);
    expect(byId("toasts").textContent).toContain("50 MiB or smaller");
  });

  it("removes a chip by identity even while a later add is still downscaling", async () => {
    let finish: (bitmap: {
      width: number;
      height: number;
      close(): void;
    }) => void = () => {};
    vi.stubGlobal(
      "createImageBitmap",
      () =>
        new Promise<{ width: number; height: number; close(): void }>(
          (resolve) => {
            finish = resolve;
          },
        ),
    );
    const { images } = await load();
    images.add([image("first.png")]);
    await flush();
    images.add([image("big.png", 1024 * 1024 + 1)]);
    await flush();
    click(query("#image-previews button"));
    expect(images.count()).toBe(0);
    finish({ width: 10, height: 10, close: vi.fn() });
    await flush();
    expect(images.count()).toBe(1);
    expect(input().files?.[0]?.name).toBe("big.png");
  });

  it("clears every attachment", async () => {
    const { images } = await load();
    images.add([image("a.png"), image("b.png")]);
    await flush();
    images.clear();
    expect(images.count()).toBe(0);
    expect(chips()).toHaveLength(0);
    expect(byId("image-previews").hidden).toBe(true);
    expect(byId("composer").hasAttribute("data-has-images")).toBe(false);
  });
});

describe("where images come from", () => {
  it("takes a pasted image and leaves other pastes alone", async () => {
    const { images } = await load();
    const paste = (items: { type: string; getAsFile(): File | null }[]) => {
      const event = Object.assign(
        new Event("paste", { bubbles: true, cancelable: true }),
        { clipboardData: { items } },
      );
      document.dispatchEvent(event);
      return event;
    };
    expect(
      paste([{ type: "text/plain", getAsFile: () => null }]).defaultPrevented,
    ).toBe(false);
    const file = image("shot.png");
    expect(
      paste([{ type: "image/png", getAsFile: () => file }]).defaultPrevented,
    ).toBe(true);
    await flush();
    expect(images.count()).toBe(1);
  });

  it("takes pasted non-image files without consuming plain-text-only pastes", async () => {
    const { images } = await load();
    const file = new File(["notes"], "notes.txt", { type: "text/plain" });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(paste, {
      clipboardData: {
        items: [
          { type: "text/plain", getAsFile: () => null },
          { type: "text/plain", getAsFile: () => file },
        ],
      },
    });
    document.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    await flush();
    expect(images.count()).toBe(1);
    expect(input().files?.[0]).toBe(file);
    expect(byId("image-previews").textContent).toContain("notes.txt");
  });

  it("keeps attached files in the form when another picker selection is rejected", async () => {
    const { images } = await load();
    const existing = new File(["notes"], "notes.txt");
    images.add([existing]);
    await flush();
    const transfer = new DataTransfer();
    transfer.items.add(sizedFile("large.zip", fullSize + 1));
    input().files = transfer.files;
    input().dispatchEvent(new Event("change"));
    await flush();
    expect(images.count()).toBe(1);
    expect([...(input().files ?? [])]).toEqual([existing]);
  });

  it("opens the picker from the attach button and takes mixed files", async () => {
    const { images } = await load();
    const open = vi.spyOn(input(), "click").mockImplementation(() => {});
    click(byId("attach-image"));
    expect(open).toHaveBeenCalledOnce();
    const transfer = new DataTransfer();
    transfer.items.add(image("picked.png"));
    transfer.items.add(
      new File(["notes"], "picked.txt", { type: "text/plain" }),
    );
    input().files = transfer.files;
    input().dispatchEvent(new Event("change"));
    await flush();
    expect(images.count()).toBe(2);
    expect([...(input().files ?? [])].map((file) => file.name)).toEqual([
      "picked.png",
      "picked.txt",
    ]);
  });

  it("restores images a queue recall handed back as base64", async () => {
    const { images } = await load();
    byId("recalled-images").innerHTML =
      `<span data-image="${btoa("png bytes")}" data-mime="image/png"></span>` +
      '<span data-image="" data-mime="image/png"></span>' +
      '<span data-image="%%%" data-mime="image/png"></span>';
    htmxEvent(document.body, "htmx:after:settle");
    await flush();
    expect(images.count()).toBe(1);
    expect(input().files?.[0]?.name).toBe("recalled.png");
    expect(byId("recalled-images").childElementCount).toBe(0);
  });

  it("only recalls images that fit alongside the draft's files", async () => {
    const { images } = await load();
    images.add([sizedFile("a", fullSize), sizedFile("b", fullSize - 1)]);
    await flush();
    byId("recalled-images").innerHTML =
      `<span data-image="${btoa("a")}"></span>`.repeat(2);
    htmxEvent(document.body, "htmx:after:settle");
    expect(images.count()).toBe(3);
    expect(input().files?.[2]?.name).toBe("recalled.png");
    expect(byId("toasts").textContent).toContain("100 MiB");
  });

  it("adds recalled images after the attached ones, up to ten, and says what was left", async () => {
    const { images } = await load();
    images.add(
      Array.from({ length: 8 }, (_, index) =>
        index % 2 === 0
          ? image(`${String(index)}.png`)
          : new File(["notes"], `${String(index)}.txt`),
      ),
    );
    await flush();
    byId("recalled-images").innerHTML =
      `<span data-image="${btoa("a")}" data-mime="image/png"></span>`.repeat(3);
    htmxEvent(document.body, "htmx:after:settle");
    expect(images.count()).toBe(10);
    expect(input().files?.[0]?.name).toBe("0.png");
    expect(input().files?.[9]?.name).toBe("recalled.png");
    expect(byId("toasts").textContent).toBe(
      "At most 10 attachments per message: 1 recalled image was not attached.",
    );
  });
});

describe("image owner cleanup", () => {
  it("restores large historical images byte-for-byte without downscaling", async () => {
    await load();
    const bytes = "x".repeat(1024 * 1024 + 1);
    byId("recalled-images").innerHTML =
      `<span data-image="${btoa(bytes)}" data-mime="image/png"></span>`;
    const bitmap = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    const { setUpImages } = await import("@web/client/images");
    const images = setUpImages(vi.fn(), byId("composer"));
    expect(images.count()).toBe(1);
    expect(await input().files?.[0]?.text()).toBe(bytes);
    expect(bitmap).not.toHaveBeenCalled();
  });

  it("revokes previews and ignores compression completing after disposal", async () => {
    await load();
    const { setUpImages } = await import("@web/client/images");
    const controller = new AbortController();
    const changed = vi.fn();
    const images = setUpImages(changed, byId("composer"), controller.signal);
    images.add([image("visible.png")]);
    await flush();
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    let finish = () => {};
    vi.stubGlobal(
      "createImageBitmap",
      () =>
        new Promise((resolve) => {
          finish = () => {
            resolve({ width: 1, height: 1, close: vi.fn() });
          };
        }),
    );
    images.add([image("pending.png", 1024 * 1024 + 1)]);
    controller.abort();
    expect(revoke).toHaveBeenCalledOnce();
    changed.mockClear();
    finish();
    await flush();
    expect(changed).not.toHaveBeenCalled();
    expect(input().files).toHaveLength(1);
  });
});

describe("downscaling", () => {
  it("preserves opaque bytes, MIME type, and name even for large non-images", async () => {
    const { images } = await load();
    const bytes = new Uint8Array(1024 * 1024 + 1);
    bytes.set([0, 255, 128, 13, 10]);
    const file = new File([bytes], "archive.bin", {
      type: "application/octet-stream",
    });
    const bitmap = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    images.add([file]);
    await flush();
    const attached = input().files?.[0];
    expect(attached).toBe(file);
    if (!attached) throw new Error("missing attachment");
    expect(new Uint8Array(await attached.arrayBuffer())).toEqual(bytes);
    expect(attached?.type).toBe("application/octet-stream");
    expect(attached?.name).toBe("archive.bin");
    expect(bitmap).not.toHaveBeenCalled();
  });

  it("leaves small files and GIFs alone", async () => {
    const bitmap = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    const { images } = await load();
    images.add([
      image("small.png", 100),
      image("anim.gif", 2 * 1024 * 1024, "image/gif"),
    ]);
    await flush();
    expect(bitmap).not.toHaveBeenCalled();
    expect(images.count()).toBe(2);
  });

  it("re-encodes a large photo as a smaller JPEG", async () => {
    fakeCanvas(300);
    const { images } = await load();
    images.add([image("photo.png", 1024 * 1024 + 1)]);
    await flush();
    const file = input().files?.[0];
    expect(file?.name).toBe("photo.png.jpg");
    expect(file?.type).toBe("image/jpeg");
    expect(file?.size).toBe(300);
  });

  it("keeps the original when the JPEG would not be smaller", async () => {
    fakeCanvas(2 * 1024 * 1024);
    const { images } = await load();
    images.add([image("photo.png", 1024 * 1024 + 1)]);
    await flush();
    expect(input().files?.[0]?.name).toBe("photo.png");
  });

  it("keeps the original when the browser cannot encode a JPEG", async () => {
    fakeCanvas(null);
    const { images } = await load();
    images.add([image("photo.png", 1024 * 1024 + 1)]);
    await flush();
    expect(input().files?.[0]?.name).toBe("photo.png");
  });

  it("keeps the original when the browser cannot decode it", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("bad")));
    const { images } = await load();
    images.add([image("odd.png", 1024 * 1024 + 1)]);
    await flush();
    expect(input().files?.[0]?.name).toBe("odd.png");
  });
});

describe("the preview dialog", () => {
  it("opens a transcript image in a modal and hands focus back", async () => {
    mount(
      '<button type="button" data-image-preview="/static/x.png"><img src="/static/x.png" alt="a chart"></button>',
    );
    const { setUpImagePreview } = await import("@web/client/images");
    setUpImagePreview();
    const trigger = query("[data-image-preview]");
    trigger.focus();
    expect(click(query("[data-image-preview] img")).defaultPrevented).toBe(
      true,
    );
    const dialog = document.querySelector("dialog.image-preview-dialog");
    if (!(dialog instanceof HTMLDialogElement)) throw new Error("no dialog");
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector("img")?.alt).toBe("a chart");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    dialog.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    await flush();
    expect(document.querySelector("dialog.image-preview-dialog")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("closes from the button and from a click on the backdrop", async () => {
    mount('<a href="#" data-image-preview="/static/x.png">open</a>');
    const { setUpImagePreview } = await import("@web/client/images");
    setUpImagePreview();
    click(query("[data-image-preview]"));
    click(query(".image-preview-close"));
    await flush();
    expect(document.querySelector("dialog")).toBeNull();
    click(query("[data-image-preview]"));
    click(query(".image-preview-image"));
    expect(document.querySelector("dialog")).not.toBeNull();
    click(query("dialog"));
    await flush();
    expect(document.querySelector("dialog")).toBeNull();
  });
});
