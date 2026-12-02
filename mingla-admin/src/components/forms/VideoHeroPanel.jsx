// #4238 — Design › Hero: Photo or Video, for any form with its own page. The
// video files come from the website media library (#4636: pick one, or upload
// an MP4 there; the library makes the poster frame from the video). The editor
// sets the full video, an optional silent preview loop, an optional poster
// photo, the title, WebVTT captions, the button label at the end, and who sees
// it (everyone, or half of visitors as a test). The preview below plays the
// real files; the live page preview beside it cannot load video (it has no
// network), so it keeps showing the photo card.
import { useCallback, useMemo, useRef, useState } from "react";
import { Film, Image as ImageIcon, Upload, X } from "lucide-react";
import { Button } from "../ui/Button";
import { MediaLibrary } from "../website/MediaLibrary";
import { useToast } from "../../context/ToastContext";
import { useServerRead } from "../../hooks/useServerRead";
import { VIDEO_HERO_LIMITS } from "../../lib/formsModel";
import { captionsProblem, cleanHeroText, heroFileAdvice, libraryUrls, refId, srtToVtt } from "../../lib/videoHeroAdmin";
import { HERO_SUPABASE_URL, heroCms } from "../../services/videoHeroService";
import { LimitedText, Seg } from "./formsUi";

const ADVICE_TONE = { ok: "text-[var(--color-text-tertiary)]", warn: "text-[#92400e]", block: "text-[#b91c1c]" };

function Slot({ title, hint, item, kind, value, onPick, onClear, canEdit, slot }) {
  const urls = libraryUrls(HERO_SUPABASE_URL, value, kind);
  const advice = heroFileAdvice(slot, item);
  return (
    <div className="flex items-start gap-3 rounded-xl border border-[var(--a-line)] p-2.5" data-hero-slot={slot}>
      <div className="h-14 w-20 flex-none overflow-hidden rounded-lg bg-[var(--a-soft)] bg-cover bg-center" style={urls ? { backgroundImage: `url(${urls.poster})` } : undefined} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-[var(--color-text-primary)]">{title}</span>
        <span className="block text-xs text-[var(--color-text-tertiary)]">{value ? item?.alt || "From the media library" : hint}</span>
        {advice ? <span className={`block text-xs ${ADVICE_TONE[advice.level]}`} data-hero-advice={advice.level}>{advice.text}</span> : null}
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <Button variant="secondary" size="sm" icon={kind === "video" ? Film : ImageIcon} disabled={!canEdit} onClick={onPick}>{value ? "Change" : "Choose or upload"}</Button>
          {value && onClear ? <Button variant="ghost" size="sm" icon={X} disabled={!canEdit} onClick={onClear}>Remove</Button> : null}
        </div>
      </div>
    </div>
  );
}

export function VideoHeroPanel({ hero, setHero, canEdit }) {
  const { addToast } = useToast();
  const [picker, setPicker] = useState(null); // { slot, accept }
  const [captionError, setCaptionError] = useState(null);
  const [captionDraft, setCaptionDraft] = useState("");
  const vttRef = useRef(null);
  const video = hero.kind === "video";

  const loadLibrary = useCallback(() => (video ? heroCms.mediaList(null, true) : Promise.resolve([])), [video]);
  const lib = useServerRead(loadLibrary);
  const library = useMemo(() => new Map((lib.data || []).map((it) => [it.id, it])), [lib.data]);
  // What the box shows: the saved captions, or the text being fixed while it is not valid yet.
  const captionText = captionError ? captionDraft : (hero.captions ?? "");

  const itemOf = (ref) => library.get(refId(ref) || "") || null;
  const full = libraryUrls(HERO_SUPABASE_URL, hero.video, "video");
  const loop = libraryUrls(HERO_SUPABASE_URL, hero.preview, "video");
  const poster = hero.poster ? libraryUrls(HERO_SUPABASE_URL, hero.poster, "photo")?.poster : full?.poster;

  const onPick = (ref, item) => {
    const slot = picker?.slot;
    setPicker(null);
    if (!slot) return;
    if (slot === "video") setHero({ video: ref, duration_s: Number(item?.duration_seconds) > 0 ? Math.min(60, Number(item.duration_seconds)) : null });
    else setHero({ [slot]: ref });
    lib.retry();
  };

  const saveCaptions = (text) => {
    const vtt = srtToVtt(text);
    const problem = captionsProblem(vtt);
    setCaptionDraft(text);
    setCaptionError(problem);
    if (!problem) setHero({ captions: vtt || null });
  };
  const loadVtt = async (e) => {
    const file = e.target.files?.[0];
    if (vttRef.current) vttRef.current.value = "";
    if (!file) return;
    if (file.size > 64 * 1024) { addToast({ variant: "error", title: "That captions file is too large." }); return; }
    saveCaptions(await file.text());
  };

  const nothing = useMemo(() => !hero.video, [hero.video]);

  return (
    <div data-video-hero-panel="">
      <span className="mb-1.5 block text-[12.5px] font-semibold text-[var(--a-text2)]">Hero on the form&apos;s own page</span>
      <Seg label="Hero" value={hero.kind} disabled={!canEdit} onChange={(v) => setHero({ kind: v })}
        options={[{ id: "photo", label: "Photo" }, { id: "video", label: "Video" }]} />
      {!video ? (
        <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">The photo above, with the headline and reasons. Choose Video to put an explainer video at the top of the page.</p>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <Slot slot="video" kind="video" title="Full video (with sound)" hint="MP4, 720p H.264, about 8 MB and 30 to 60 seconds." value={hero.video} item={itemOf(hero.video)}
            canEdit={canEdit} onPick={() => setPicker({ slot: "video", accept: ["video"] })} />
          <Slot slot="preview" kind="video" title="Preview loop (silent, optional)" hint="About 6 seconds, no sound, under 500 KB. Plays on the card." value={hero.preview} item={itemOf(hero.preview)}
            canEdit={canEdit} onPick={() => setPicker({ slot: "preview", accept: ["video"] })} onClear={() => setHero({ preview: null })} />
          <Slot slot="poster" kind="photo" title="Poster (optional)" hint="Without one, the card shows the full video's own cover frame." value={hero.poster} item={itemOf(hero.poster)}
            canEdit={canEdit} onPick={() => setPicker({ slot: "poster", accept: ["photo"] })} onClear={() => setHero({ poster: null })} />

          <LimitedText label="Video title (after “Watch:”)" value={hero.title} limit={VIDEO_HERO_LIMITS.title} disabled={!canEdit} placeholder="Mingla for restaurants"
            onChange={(v) => setHero({ title: cleanHeroText(v, "title") })} />
          <LimitedText label="Button in the video" value={hero.cta} limit={VIDEO_HERO_LIMITS.cta} disabled={!canEdit} placeholder="Book a free demo"
            onChange={(v) => setHero({ cta: cleanHeroText(v, "cta") })} />
          <p className="-mt-2 text-xs text-[var(--color-text-tertiary)]">Always on screen in the player and big at the end. It closes the video and takes people to the first question of the form.</p>

          <div>
            <span className="mb-1.5 block text-[12.5px] font-semibold text-[var(--a-text2)]">Captions (WebVTT, optional, on by default)</span>
            <textarea value={captionText} disabled={!canEdit} rows={4} onChange={(e) => saveCaptions(e.target.value)} aria-label="Captions (WebVTT)"
              placeholder={"WEBVTT\n\n00:00.000 --> 00:03.000\nThursday is quiet."} data-hero-captions=""
              className="w-full rounded-xl border border-[var(--a-line)] bg-[var(--a-panel)] p-2.5 font-mono text-xs" />
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" icon={Upload} disabled={!canEdit} onClick={() => vttRef.current?.click()}>Load a .vtt or .srt file</Button>
              <input ref={vttRef} type="file" accept=".vtt,.srt,text/vtt" hidden onChange={loadVtt} />
              {captionError ? <span className="text-xs text-[#b91c1c]" role="alert" data-hero-captions-error="">{captionError}</span> : null}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-[12.5px] font-semibold text-[var(--a-text2)]">Show video to</span>
            <Seg label="Show video to" value={hero.show_to} disabled={!canEdit} onChange={(v) => setHero({ show_to: v })}
              options={[{ id: "all", label: "Everyone" }, { id: "half", label: "Half of visitors (test)" }]} />
            <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">{hero.show_to === "half"
              ? "Each visitor is kept in one half. The other half sees the photo card. Results › Video compares the two halves."
              : "Every visitor sees the video card."}</p>
          </div>

          <div data-hero-preview="">
            <span className="mb-1.5 block text-[12.5px] font-semibold text-[var(--a-text2)]">Preview</span>
            {nothing ? <p className="text-xs text-[var(--color-text-tertiary)]">Choose the full video to preview it here.</p> : (
              <div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <video key={full?.src} src={full?.src} poster={poster} controls preload="metadata" playsInline className="w-full rounded-xl bg-black" aria-label="The full video" />
                {loop ? <video key={loop.src} src={loop.src} muted loop autoPlay playsInline preload="metadata" className="w-full rounded-xl bg-black" aria-label="The preview loop" /> : null}
              </div>
            )}
            <p className="mt-1 text-xs text-[var(--color-text-tertiary)]">The live page preview on the right can&apos;t load videos, so it keeps the photo. Publish, then open the page to see the card.</p>
          </div>
        </div>
      )}
      {picker ? (
        <MediaLibrary open onClose={() => setPicker(null)} cms={heroCms} supabaseUrl={HERO_SUPABASE_URL} mode="pick" accept={picker.accept}
          canEdit={canEdit} onPick={onPick} />
      ) : null}
    </div>
  );
}
