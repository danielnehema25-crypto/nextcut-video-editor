import { ChangeEvent, DragEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines, ChevronDown, Clapperboard, Crop, Film, FolderOpen, Gauge,
  ImagePlus, Layers3, Maximize2, Music2, Pause, Play, Plus, Scissors,
  Settings2, Sparkles, Type, Undo2, Redo2, Volume2, WandSparkles, X
} from "lucide-react";

type MediaClip = {
  id: string;
  name: string;
  url: string;
  kind: "video" | "image" | "audio";
  trackIndex: number;
  timelineStart: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  duration: number;
  sourceDuration: number;
  trimStart: number;
  trimEnd: number;
  file: File;
};

const openProjectDatabase = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const request = indexedDB.open("nextcut-projects", 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains("projects")) db.createObjectStore("projects");
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("Project storage is busy. Close other NextCut tabs and try again."));
});

const formatTime = (seconds: number) => {
  if (!Number.isFinite(seconds)) return "00:00";
  const mins = Math.floor(seconds / 60).toString().padStart(2, "0");
  const secs = Math.floor(seconds % 60).toString().padStart(2, "0");
  return `${mins}:${secs}`;
};

export default function App() {
  const [clips, setClips] = useState<MediaClip[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);\n  const [timelineTime, setTimelineTime] = useState(0);
  const [dragId, setDragId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState("Media");
  const [projectName, setProjectName] = useState("Untitled project");
  const [renaming, setRenaming] = useState(false);
  const [muted, setMuted] = useState(false);
  const [overlayText, setOverlayText] = useState("");
  const [overlaySize, setOverlaySize] = useState(32);
  const [overlayColor, setOverlayColor] = useState("#ffffff");
  const [playbackRate, setPlaybackRate] = useState(1);
  const [audioVolume, setAudioVolume] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [scale, setScale] = useState(1);
  const [flipHorizontal, setFlipHorizontal] = useState(false);
  const previewTransform = `rotate(${rotation}deg) scale(${scale * (flipHorizontal ? -1 : 1)}, ${scale})`;
  const fileInput = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);\n  const videoTrackRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const audioRef = useRef<HTMLAudioElement>(null);
  const mixContextRef = useRef<AudioContext | null>(null);
  const mixSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const mixFrameRef = useRef<number | null>(null);
  const timelineClockRef = useRef(0);
  const undoStack = useRef<MediaClip[][]>([]);
  const continuePlaybackRef = useRef(false);
  const advancingClipRef = useRef(false);
  const redoStack = useRef<MediaClip[][]>([]);
  const [, refreshHistory] = useState(0);
  const saveHistory = (next: MediaClip[]) => {
    undoStack.current = [...undoStack.current.slice(-49), clips];
    redoStack.current = [];
    setClips(next);
    refreshHistory((value) => value + 1);
  };
  const undo = () => {
    if (!undoStack.current.length) return;
    redoStack.current = [...redoStack.current, clips];
    setClips(undoStack.current[undoStack.current.length - 1]);
    undoStack.current = undoStack.current.slice(0, -1);
    refreshHistory((value) => value + 1);
  };
  const redo = () => {
    if (!redoStack.current.length) return;
    undoStack.current = [...undoStack.current, clips];
    setClips(redoStack.current[redoStack.current.length - 1]);
    redoStack.current = redoStack.current.slice(0, -1);
    refreshHistory((value) => value + 1);
  };

  const selected = clips.find((clip) => clip.id === selectedId) ?? null;
  const totalDuration = useMemo(
    () => clips.reduce((end, clip) => Math.max(end, (clip.timelineStart ?? 0) + clip.duration), 0),
    [clips]
  );
  const selectedIndex = clips.findIndex((clip) => clip.id === selectedId);

  useEffect(() => {
    return () => clips.forEach((clip) => URL.revokeObjectURL(clip.url));
  }, []);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
    if (audioRef.current) audioRef.current.volume = audioVolume;
  }, [playbackRate, audioVolume, selectedId]);

  useEffect(() => {
    const shouldContinue = continuePlaybackRef.current;
    continuePlaybackRef.current = false;
    advancingClipRef.current = false;
    setPlaying(shouldContinue);
    const start = selected?.trimStart ?? 0;
    setCurrentTime(start);
    if (videoRef.current) {
      videoRef.current.currentTime = start;
      if (shouldContinue) void videoRef.current.play().catch(() => setPlaying(false));
    }
    if (audioRef.current) {
      audioRef.current.currentTime = start;
      if (shouldContinue) void audioRef.current.play().catch(() => setPlaying(false));
    }
  }, [selectedId]);

  const updateTrim = (id: string, edge: "start" | "end", value: number) => {
    const next = clips.map((clip) => {
      if (clip.id !== id) return clip;
      const nextStart = edge === "start" ? Math.min(value, clip.trimEnd - 0.1) : clip.trimStart;
      const nextEnd = edge === "end" ? Math.max(value, clip.trimStart + 0.1) : clip.trimEnd;
      return { ...clip, trimStart: nextStart, trimEnd: nextEnd, duration: nextEnd - nextStart };
    });
    saveHistory(next);
    if (edge === "start" && videoRef.current) videoRef.current.currentTime = value;
    if (edge === "start" && audioRef.current) audioRef.current.currentTime = value;
    if (edge === "start") setCurrentTime(value);
  };

  const addFiles = (files: FileList | File[]) => {
    const incoming = Array.from(files).filter((file) =>
      file.type.startsWith("video/") || file.type.startsWith("image/") || file.type.startsWith("audio/")
    );
    let appendAt = clips.reduce((end, clip) => Math.max(end, (clip.timelineStart ?? 0) + clip.duration), 0);
    const created = incoming.map((file) => ({
      id: crypto.randomUUID(),
      name: file.name,
      url: URL.createObjectURL(file),
      kind: file.type.startsWith("video/") ? "video" as const : file.type.startsWith("audio/") ? "audio" as const : "image" as const,
      trackIndex: 0,
      timelineStart: appendAt,
      volume: 1,
      fadeIn: 0,
      fadeOut: 0,
      duration: file.type.startsWith("image/") ? 5 : 10,
      sourceDuration: file.type.startsWith("image/") ? 5 : 10,
      trimStart: 0,
      trimEnd: file.type.startsWith("image/") ? 5 : 10,
      file,
    })).map((clip) => { const placed = { ...clip, timelineStart: appendAt }; appendAt += clip.duration; return placed; });
    if (!selectedId && created.length) setSelectedId(created[0].id);
    if (created.length) saveHistory([...clips, ...created]);
  };

  const handleFiles = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) addFiles(event.target.files);
    event.target.value = "";
  };

  const removeClip = (id: string) => {
    const next = clips.filter((item) => item.id !== id);
    saveHistory(next);
    if (selectedId === id) setSelectedId(next[0]?.id ?? null);
  };

  const splitSelectedClip = () => {
    if (!selected || selected.kind !== "video") return;
    const splitPoint = currentTime;
    if (splitPoint <= selected.trimStart + 0.1 || splitPoint >= selected.trimEnd - 0.1) {
      alert("Move the playhead inside the selected clip before splitting.");
      return;
    }
    const left: MediaClip = { ...selected, id: crypto.randomUUID(), trimEnd: splitPoint, duration: splitPoint - selected.trimStart };
    const right: MediaClip = { ...selected, id: crypto.randomUUID(), trimStart: splitPoint, timelineStart: (selected.timelineStart ?? 0) + (splitPoint - selected.trimStart), duration: selected.trimEnd - splitPoint };
    const index = clips.findIndex((item) => item.id === selected.id);
    if (index < 0) return;
    const next = [...clips];
    next.splice(index, 1, left, right);
    saveHistory(next);
    setSelectedId(right.id);
    setCurrentTime(splitPoint);
    setPlaying(false);
    if (videoRef.current) { videoRef.current.pause(); videoRef.current.currentTime = splitPoint; }
  };

  const updateSelectedAudio = (field: "volume" | "fadeIn" | "fadeOut", value: number) => {
    if (!selected) return;
    const next = clips.map((clip) => clip.id === selected.id ? { ...clip, [field]: field === "volume" ? Math.max(0, Math.min(1, value)) : Math.max(0, Math.min(clip.duration, value)) } : clip);
    saveHistory(next);
  };

  const applyClipVolume = (clip: MediaClip, time: number) => {
    const elapsed = Math.max(0, time - clip.trimStart);
    const remaining = Math.max(0, clip.trimEnd - time);
    const fadeInLevel = clip.fadeIn > 0 ? Math.min(1, elapsed / clip.fadeIn) : 1;
    const fadeOutLevel = clip.fadeOut > 0 ? Math.min(1, remaining / clip.fadeOut) : 1;
    const volume = audioVolume * (clip.volume ?? 1) * Math.min(fadeInLevel, fadeOutLevel);
    if (clip.kind === "video" && videoRef.current) videoRef.current.volume = Math.max(0, Math.min(1, volume));
    if (clip.kind === "audio" && audioRef.current) audioRef.current.volume = Math.max(0, Math.min(1, volume));
  };

  useEffect(() => {
    if (selected && selected.kind !== "image") applyClipVolume(selected, currentTime);
  }, [selectedId, audioVolume, currentTime, clips]);

  const moveSelectedTrack = (trackIndex: number) => {
    if (!selected) return;
    const next = clips.map((clip) => clip.id === selected.id ? { ...clip, trackIndex } : clip);
    saveHistory(next);
  };

  const reorder = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const from = clips.findIndex((item) => item.id === dragId);
    const to = clips.findIndex((item) => item.id === targetId);
    if (from >= 0 && to >= 0) {
      const next = [...clips];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      saveHistory(next);
    }
    setDragId(null);
  };

  const advanceToNextClip = () => {
    if (advancingClipRef.current) return;
    advancingClipRef.current = true;
    if (selectedIndex < 0) { setPlaying(false); advancingClipRef.current = false; return; }
    const next = clips.slice(selectedIndex + 1).find((clip) => clip.kind !== "image");
    if (!next) { setPlaying(false); continuePlaybackRef.current = false; advancingClipRef.current = false; return; }
    continuePlaybackRef.current = true;
    setSelectedId(next.id);
  };

  const stopTimelinePlayback = () => {
    if (mixFrameRef.current !== null) cancelAnimationFrame(mixFrameRef.current);
    mixFrameRef.current = null;
    mixSourcesRef.current.forEach((source) => { try { source.stop(); } catch { /* already stopped */ } });
    mixSourcesRef.current = [];
    videoRef.current?.pause();
    audioRef.current?.pause();
    setPlaying(false);
  };

  const startTimelinePlayback = async (from: number) => {
    if (!clips.length || from >= totalDuration) return;
    const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const context = mixContextRef.current ?? new AudioContextClass();
    mixContextRef.current = context;
    if (context.state === "suspended") await context.resume();
    mixSourcesRef.current.forEach((source) => { try { source.stop(); } catch { /* already stopped */ } });
    mixSourcesRef.current = [];

    const audioClips = clips.filter((clip) => clip.kind === "audio" && clip.timelineStart + clip.duration > from && clip.timelineStart < totalDuration);
    await Promise.all(audioClips.map(async (clip) => {
      try {
        const buffer = await context.decodeAudioData(await clip.file.arrayBuffer());
        const elapsed = Math.max(0, from - clip.timelineStart);
        const sourceOffset = clip.trimStart + elapsed;
        const remaining = Math.max(0, clip.trimEnd - sourceOffset);
        if (!remaining) return;
        const delay = Math.max(0, clip.timelineStart - from);
        const source = context.createBufferSource();
        const gain = context.createGain();
        source.buffer = buffer;
        source.playbackRate.value = playbackRate;
        const base = muted ? 0 : (clip.volume ?? 1) * audioVolume;
        const startAt = context.currentTime + delay;
        const fadeInRemaining = Math.max(0, (clip.fadeIn ?? 0) - elapsed);
        const fadeOutStart = Math.max(0, remaining - (clip.fadeOut ?? 0));
        gain.gain.setValueAtTime(base * (clip.fadeIn > 0 && elapsed < clip.fadeIn ? elapsed / clip.fadeIn : 1), startAt);
        if (fadeInRemaining > 0) gain.gain.linearRampToValueAtTime(base, startAt + fadeInRemaining / playbackRate);
        if (clip.fadeOut > 0 && fadeOutStart < remaining) {
          gain.gain.setValueAtTime(base, startAt + fadeOutStart / playbackRate);
          gain.gain.linearRampToValueAtTime(0, startAt + remaining / playbackRate);
        }
        source.connect(gain);
        gain.connect(context.destination);
        source.start(startAt, sourceOffset, remaining);
        mixSourcesRef.current.push(source);
      } catch (error) {
        console.warn("Could not mix audio clip:", clip.name, error);
      }
    }));

    timelineClockRef.current = from;
    setTimelineTime(from);
    setPlaying(true);
    let last = performance.now();
    const tick = (now: number) => {
      const delta = Math.max(0, (now - last) / 1000) * playbackRate;
      last = now;
      timelineClockRef.current = Math.min(totalDuration, timelineClockRef.current + delta);
      const cursor = timelineClockRef.current;
      setTimelineTime(cursor);
      clips.filter((clip) => clip.kind === "video").forEach((clip) => {
        const video = videoTrackRefs.current[clip.id];
        const active = cursor >= clip.timelineStart && cursor < clip.timelineStart + clip.duration;
        if (!video) return;
        if (active) {
          const sourceTime = Math.min(clip.trimEnd, clip.trimStart + cursor - clip.timelineStart);
          if (Math.abs(video.currentTime - sourceTime) > 0.35) video.currentTime = sourceTime;
          video.playbackRate = playbackRate;
          if (video.paused) void video.play().catch(() => undefined);
        } else if (!video.paused) video.pause();
      });
      if (selected && cursor >= selected.timelineStart && cursor < selected.timelineStart + selected.duration) {
        setCurrentTime(Math.min(selected.trimEnd, selected.trimStart + cursor - selected.timelineStart));
      }
      if (cursor >= totalDuration) {
        stopTimelinePlayback();
        return;
      }
      mixFrameRef.current = requestAnimationFrame(tick);
    };
    tick(performance.now());
    mixFrameRef.current = requestAnimationFrame(tick);
  };

  const togglePlayback = async () => {
    if (playing) {
      stopTimelinePlayback();
      return;
    }
    const requestedFrom = timelineTime > 0 ? timelineTime : (selected ? Math.max(0, selected.timelineStart + currentTime - selected.trimStart) : 0);
    const from = requestedFrom >= totalDuration ? 0 : requestedFrom;
    await startTimelinePlayback(from);
  };

  const seekTimeline = (value: number) => {
    const safeTime = Math.max(0, Math.min(totalDuration, value));
    if (mixFrameRef.current !== null) stopTimelinePlayback();
    timelineClockRef.current = safeTime;
    setTimelineTime(safeTime);
    if (selected) {
      const local = selected.trimStart + safeTime - selected.timelineStart;
      if (safeTime >= selected.timelineStart && safeTime < selected.timelineStart + selected.duration) {
        const clamped = Math.min(selected.trimEnd, Math.max(selected.trimStart, local));
        setCurrentTime(clamped);
        if (selected.kind === "video" && videoRef.current) videoRef.current.currentTime = clamped;
        if (selected.kind === "audio" && audioRef.current) audioRef.current.currentTime = clamped;
      }
    }
    clips.filter((clip) => clip.kind === "video").forEach((clip) => {
      const video = videoTrackRefs.current[clip.id];
      if (!video) return;
      if (safeTime >= clip.timelineStart && safeTime < clip.timelineStart + clip.duration) {
        video.currentTime = Math.min(clip.trimEnd, clip.trimStart + safeTime - clip.timelineStart);
      } else video.pause();
    });
  };

  const seekSelectedClip = (value: number) => {
    if (!selected || selected.kind === "image") return;
    const safeTime = Math.min(selected.trimEnd, Math.max(selected.trimStart, value));
    if (videoRef.current) videoRef.current.currentTime = safeTime;
    if (audioRef.current) audioRef.current.currentTime = safeTime;
    setCurrentTime(safeTime);
  };

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable;
      if (typing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
      } else if (event.code === "Space" && selected && selected.kind !== "image") {
        event.preventDefault();
        void togglePlayback();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        splitSelectedClip();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [selectedId, playing, clips, currentTime]);


  const saveProject = async () => {
    if (!clips.length) { alert("Import some media before saving your project."); return; }
    try {
      const payload = {
        name: projectName,
        settings: { rotation, scale, flipHorizontal, overlayText, overlaySize, overlayColor, playbackRate, audioVolume, muted },
        clips: await Promise.all(clips.map(async (clip) => ({
          id: clip.id, name: clip.name, kind: clip.kind, timelineStart: clip.timelineStart ?? 0, volume: clip.volume ?? 1,
          fadeIn: clip.fadeIn ?? 0, fadeOut: clip.fadeOut ?? 0,
          duration: clip.duration, sourceDuration: clip.sourceDuration,
          trimStart: clip.trimStart, trimEnd: clip.trimEnd, trackIndex: clip.trackIndex ?? 0,
          blob: clip.file,
        }))),
      };
      const db = await openProjectDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("projects", "readwrite");
        tx.objectStore("projects").put(payload, "autosave");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      alert("Project saved on this device.");
    } catch (error) {
      console.error(error);
      alert("Could not save this project. Check available device storage.");
    }
  };

  const loadProject = async () => {
    try {
      const db = await openProjectDatabase();
      const payload = await new Promise<any>((resolve, reject) => {
        const tx = db.transaction("projects", "readonly");
        const get = tx.objectStore("projects").get("autosave");
        get.onsuccess = () => resolve(get.result);
        get.onerror = () => reject(get.error);
      });
      db.close();
      if (!payload?.clips?.length) { alert("No saved NextCut project was found on this device."); return; }
      clips.forEach((clip) => URL.revokeObjectURL(clip.url));
      const restored: MediaClip[] = payload.clips.map((clip: any) => {
        const file = new File([clip.blob], clip.name, { type: clip.blob.type || "application/octet-stream" });
        return { ...clip, trackIndex: clip.trackIndex ?? 0, timelineStart: clip.timelineStart ?? 0, volume: clip.volume ?? 1, fadeIn: clip.fadeIn ?? 0, fadeOut: clip.fadeOut ?? 0, file, url: URL.createObjectURL(file) };
      });
      undoStack.current = [];
      redoStack.current = [];
      setClips(restored);
      setSelectedId(restored[0]?.id ?? null);
      setProjectName(payload.name || "Untitled project");
      if (payload.settings) {
        setRotation(payload.settings.rotation ?? 0);
        setScale(payload.settings.scale ?? 1);
        setFlipHorizontal(payload.settings.flipHorizontal ?? false);
        setOverlayText(payload.settings.overlayText ?? "");
        setOverlaySize(payload.settings.overlaySize ?? 32);
        setOverlayColor(payload.settings.overlayColor ?? "#ffffff");
        setPlaybackRate(payload.settings.playbackRate ?? 1);
        setAudioVolume(payload.settings.audioVolume ?? 1);
        setMuted(payload.settings.muted ?? false);
      }
      setCurrentTime(restored[0]?.trimStart ?? 0);
      setPlaying(false);
      refreshHistory((value) => value + 1);
      alert("Saved project loaded.");
    } catch (error) {
      console.error(error);
      alert("Could not load the saved project.");
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
  };

  const durationLabel = totalDuration ? formatTime(totalDuration) : "00:00";

  return (
    <div className="app-shell" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      <header className="topbar">
        <div className="brand"><div className="brand-mark"><Clapperboard size={19} /></div><span>Next<span className="brand-accent">Cut</span></span></div>
        <div className="top-divider" />
        <button className="project-title" onClick={() => setRenaming(true)}>
          {renaming ? <input autoFocus value={projectName} onChange={(e) => setProjectName(e.target.value)} onBlur={() => setRenaming(false)} onKeyDown={(e) => e.key === "Enter" && setRenaming(false)} /> : <>{projectName}<ChevronDown size={14} /></>}
        </button>
        <div className="top-spacer" />
        <button className="icon-button" title="Undo" onClick={undo} disabled={!undoStack.current.length}><Undo2 size={17} /></button>
        <button className="icon-button" title="Redo" onClick={redo} disabled={!redoStack.current.length}><Redo2 size={17} /></button>
        <button className="settings-button" onClick={saveProject}>Save</button><button className="settings-button" onClick={loadProject}>Open</button>
        <button className="export-button" onClick={() => alert("Export is coming in a later NextCut milestone.")}>Export <ChevronDown size={15} /></button>
      </header>

      <main className="workspace">
        <aside className="left-panel">
          <div className="panel-tabs">
            {[
              { name: "Media", icon: Film },
              { name: "Audio", icon: Music2 },
              { name: "Text", icon: Type },
              { name: "Effects", icon: Sparkles },
            ].map(({ name, icon: Icon }) => (
              <button key={name} className={activeTab === name ? "panel-tab active" : "panel-tab"} onClick={() => setActiveTab(name)}>
                <Icon size={18} /><span>{name}</span>
              </button>
            ))}
          </div>
          <div className="panel-content">
            <div className="section-heading"><h3>{activeTab}</h3><button className="subtle-icon" onClick={() => fileInput.current?.click()}><Plus size={17} /></button></div>
            {activeTab === "Media" ? (
              <>
                <button className="import-card" onClick={() => fileInput.current?.click()}>
                  <div className="import-icon"><FolderOpen size={22} /></div>
                  <strong>Import media</strong>
                  <span>Videos, images and audio from your device</span>
                  <small>Browse files</small>
                </button>
                <input ref={fileInput} type="file" accept="video/*,image/*,audio/*" multiple hidden onChange={handleFiles} />
                <div className="media-heading"><span>Project media</span><span>{clips.length} files</span></div>
                {clips.length ? <div className="media-grid">{clips.map((clip) => (
                  <button className={selectedId === clip.id ? "media-item chosen" : "media-item"} key={clip.id} onClick={() => setSelectedId(clip.id)}>
                    <div className="media-thumb">{clip.kind === "video" ? <video src={clip.url} muted /> : clip.kind === "image" ? <img src={clip.url} alt="" /> : <div className="audio-file-thumb"><Music2 size={22} /></div>}<span className="media-kind">{clip.kind === "video" ? <Film size={12} /> : clip.kind === "audio" ? <Music2 size={12} /> : <ImagePlus size={12} />}</span></div>
                    <span className="media-name">{clip.name}</span>
                  </button>
                ))}</div> : <div className="empty-media">Your imported files will appear here.</div>}
              </>
            ) : activeTab === "Audio" ? (
              <div className="text-tools audio-tools">
                <button className="import-card" onClick={() => fileInput.current?.click()}><div className="import-icon"><Music2 size={22} /></div><strong>Import audio</strong><span>Music, sound effects or voice recordings</span><small>Browse audio files</small></button>
                <div className="text-setting-label"><label htmlFor="audio-volume">Preview volume</label><strong>{Math.round(audioVolume * 100)}%</strong></div>
                <input id="audio-volume" type="range" min="0" max="1" step="0.01" value={audioVolume} onChange={(e) => setAudioVolume(Number(e.target.value))} />
                <p className="text-tool-note">Volume changes apply to the selected audio clip during preview.</p>
                <div className="media-heading"><span>Audio clips</span><span>{clips.filter((clip) => clip.kind === "audio").length}</span></div>
                {clips.filter((clip) => clip.kind === "audio").map((clip) => <button key={clip.id} className={selectedId === clip.id ? "audio-library-item chosen" : "audio-library-item"} onClick={() => setSelectedId(clip.id)}><Music2 size={15} /><span>{clip.name}</span></button>)}
              </div>
            ) : activeTab === "Text" ? (
              <div className="text-tools">
                <label htmlFor="overlay-copy">Text overlay</label>
                <textarea id="overlay-copy" value={overlayText} onChange={(e) => setOverlayText(e.target.value)} placeholder="Type your title or caption..." rows={4} />
                <div className="text-setting-label"><label htmlFor="overlay-size">Text size</label><strong>{overlaySize}px</strong></div>
                <input id="overlay-size" type="range" min="16" max="64" value={overlaySize} onChange={(e) => setOverlaySize(Number(e.target.value))} />
                <label htmlFor="overlay-color">Text colour</label>
                <input id="overlay-color" type="color" value={overlayColor} onChange={(e) => setOverlayColor(e.target.value)} />
                <button className="clear-overlay" onClick={() => setOverlayText("")}>Clear text</button>
                <p className="text-tool-note">Your text appears over the selected video or image preview.</p>
              </div>
            ) : (
              <div className="coming-soon"><div className="coming-icon"><WandSparkles size={22} /></div><strong>{activeTab} tools</strong><p>This workspace is being built. Import media first to get started.</p></div>
            )}
          </div>
          <div className="storage-note"><Layers3 size={15} /><span>Media stays on this device for now</span></div>
        </aside>

        <section className="editor-main">
          <div className="preview-toolbar"><span>Preview</span><div className="preview-tools"><span>Fit</span><ChevronDown size={13} /><button className="subtle-icon"><Maximize2 size={15} /></button></div></div>
          <div className="preview-stage">
            {clips.some((clip) => clip.kind === "video" || clip.kind === "image") ? (
              <div className="preview-frame video-composition">
                {clips.filter((clip) => clip.kind === "video" || clip.kind === "image").sort((a, b) => (a.trackIndex ?? 0) - (b.trackIndex ?? 0)).map((clip) => {
                  const active = playing
                    ? timelineTime >= clip.timelineStart && timelineTime < clip.timelineStart + clip.duration
                    : selected?.id === clip.id;
                  if (clip.kind === "image") return <img
                    key={clip.id}
                    src={clip.url}
                    alt={clip.name}
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: "100%",
                      height: "100%",
                      maxWidth: "100%",
                      maxHeight: "100%",
                      objectFit: "contain",
                      transform: selected?.id === clip.id ? previewTransform : undefined,
                      zIndex: clip.trackIndex + 1,
                      opacity: active ? 1 : 0,
                      pointerEvents: "none"
                    }}
                  />;
                  return <video
                    key={clip.id}
                    ref={(node) => { videoTrackRefs.current[clip.id] = node; if (selected?.id === clip.id) videoRef.current = node; }}
                    src={clip.url}
                    muted
                    playsInline
                    preload="auto"
                    onLoadedMetadata={(e) => {
                      const actual = e.currentTarget.duration;
                      if (Number.isFinite(actual) && actual > 0 && clip.sourceDuration === 10 && clip.trimStart === 0 && clip.trimEnd === 10) {
                        setClips((items) => items.map((item) => item.id === clip.id ? { ...item, sourceDuration: actual, trimEnd: actual, duration: actual } : item));
                      }
                    }}
                    style={{
                      transform: selected?.id === clip.id ? previewTransform : undefined,
                      zIndex: clip.trackIndex + 1,
                      opacity: active ? 1 : 0,
                      pointerEvents: active ? "auto" : "none"
                    }}
                  />;
                })}
                {overlayText && <div className="preview-text-overlay" style={{ fontSize: `${overlaySize}px`, color: overlayColor }}>{overlayText}</div>}
              </div>
            ) : selected?.kind === "audio" ? (
              <div className="preview-frame"><div className="audio-preview"><Music2 size={42} /><strong>{selected.name}</strong><audio ref={audioRef} src={selected.url} controls muted={muted} onLoadedMetadata={(e) => { const actual = e.currentTarget.duration; if (Number.isFinite(actual) && actual > 0) setClips((items) => items.map((clip) => clip.id === selected.id && clip.sourceDuration === 10 && clip.trimStart === 0 && clip.trimEnd === 10 ? { ...clip, sourceDuration: actual, trimEnd: actual, duration: actual } : clip)); }} onTimeUpdate={(e) => { const time = e.currentTarget.currentTime; applyClipVolume(selected, time); if (time >= selected.trimEnd) { e.currentTarget.pause(); e.currentTarget.currentTime = selected.trimEnd; advanceToNextClip(); } else setCurrentTime(time); }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} /></div></div>
            ) : selected?.kind === "image" ? (
              <div className="preview-frame"><img src={selected.url} alt={selected.name} style={{ transform: previewTransform }} />{overlayText && <div className="preview-text-overlay" style={{ fontSize: `${overlaySize}px`, color: overlayColor }}>{overlayText}</div>}</div>
            ) : (
              <div className="preview-empty"><div className="preview-empty-icon"><Film size={30} /></div><h2>Your story starts here</h2><p>Import videos or images to begin editing</p><button className="primary-button" onClick={() => fileInput.current?.click()}><Plus size={16} /> Add media</button></div>
            )}
          </div>
          <div className="playback-bar">
            <div className="playback-left"><button className="round-play" onClick={togglePlayback} disabled={!clips.length}>{playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</button><span className="time-readout">{selected ? formatTime(Math.max(0, currentTime - selected.trimStart)) : "00:00"} <i>/</i> {selected ? formatTime(selected.duration) : "00:00"}</span></div>
            <div className="playback-center"><button className="subtle-icon" onClick={() => { const start = selected?.trimStart ?? 0; if (videoRef.current) videoRef.current.currentTime = start; if (audioRef.current) audioRef.current.currentTime = start; setCurrentTime(start); }}><Undo2 size={16} /></button><span>{selectedIndex >= 0 ? `Clip ${selectedIndex + 1} of ${clips.length}` : "No clip selected"}</span></div>
            <div className="playback-right"><button className={muted ? "subtle-icon muted" : "subtle-icon"} onClick={() => setMuted(!muted)}><Volume2 size={17} /></button><button className="subtle-icon"><Gauge size={17} /></button></div>
          </div>
          <section className="timeline">
            <div className="timeline-header"><div className="timeline-title"><span>Timeline</span><span className="timeline-duration">{durationLabel}</span></div><div className="timeline-actions"><button className="subtle-icon" onClick={undo} disabled={!undoStack.current.length} title="Undo"><Undo2 size={15} /></button><button className="subtle-icon" onClick={redo} disabled={!redoStack.current.length} title="Redo"><Redo2 size={15} /></button><button className="subtle-icon" onClick={splitSelectedClip} disabled={!selected || selected.kind !== "video"} title="Split selected clip at preview position"><Scissors size={15} /></button><button className="zoom-button">−</button><span>100%</span><button className="zoom-button">+</button></div></div>
            <div className="ruler"><span>00:00</span><span>00:05</span><span>00:10</span><span>00:15</span><span>00:20</span><span>00:25</span></div>
            {totalDuration > 0 && <div className="timeline-scrubber">
              <span>Playhead</span>
              <input aria-label="Seek across timeline" type="range" min={0} max={Math.max(0.1, totalDuration)} step="0.05" value={Math.min(totalDuration, timelineTime)} onPointerDown={() => { if (mixFrameRef.current !== null) stopTimelinePlayback(); }} onChange={(e) => seekTimeline(Number(e.target.value))} />
              <strong>{formatTime(timelineTime)}</strong>
            </div>}
            {[0, 1, 2].map((trackIndex) => (
              <div className="track-row" key={`video-track-${trackIndex}`}>
                <div className="track-label"><Film size={15} /><span>Video {trackIndex + 1}</span></div>
                <div className="track-content" style={{ minWidth: `${Math.max(900, totalDuration * 13 + 100)}px` }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (dragId) { saveHistory(clips.map((clip) => clip.id === dragId ? { ...clip, trackIndex } : clip)); setDragId(null); } }}>
                  {clips.filter((clip) => clip.kind !== "audio" && (clip.trackIndex ?? 0) === trackIndex).map((clip) => (
                    <div key={clip.id} draggable onDragStart={() => setDragId(clip.id)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.stopPropagation(); reorder(clip.id); }} onClick={() => setSelectedId(clip.id)} className={selectedId === clip.id ? "timeline-clip selected" : "timeline-clip"} style={{ width: `${Math.max(112, clip.duration * 13)}px`, marginLeft: `${(clip.timelineStart ?? 0) * 13}px` }}>
                      <div className="clip-thumb">{clip.kind === "video" ? <video src={clip.url} muted /> : <img src={clip.url} alt="" />}</div><div className="clip-info"><span>{clip.name}</span><small>{formatTime(clip.duration)}</small></div><button className="clip-remove" onClick={(e) => { e.stopPropagation(); removeClip(clip.id); }} title="Remove clip"><X size={12} /></button>
                    </div>
                  ))}
                  {trackIndex === 0 && !clips.some((clip) => clip.kind !== "audio") && <button className="track-placeholder" onClick={() => fileInput.current?.click()}><Plus size={15} /> Add a video or image</button>}
                </div>
              </div>
            ))}
            {[0, 1, 2].map((trackIndex) => (
              <div className="track-row secondary-track" key={`audio-track-${trackIndex}`}>
                <div className="track-label"><AudioLines size={15} /><span>Audio {trackIndex + 1}</span></div>
                <div className="track-content" style={{ minWidth: `${Math.max(900, totalDuration * 13 + 100)}px` }} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (dragId) { saveHistory(clips.map((clip) => clip.id === dragId ? { ...clip, trackIndex } : clip)); setDragId(null); } }}>
                  {clips.filter((clip) => clip.kind === "audio" && (clip.trackIndex ?? 0) === trackIndex).map((clip) => (
                    <div key={clip.id} draggable onDragStart={() => setDragId(clip.id)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.stopPropagation(); reorder(clip.id); }} onClick={() => setSelectedId(clip.id)} className={selectedId === clip.id ? "timeline-clip audio-timeline-clip selected" : "timeline-clip audio-timeline-clip"} style={{ width: `${Math.max(112, clip.duration * 13)}px`, marginLeft: `${(clip.timelineStart ?? 0) * 13}px` }}>
                      <div className="audio-clip-icon"><Music2 size={17} /></div><div className="clip-info"><span>{clip.name}</span><small>{formatTime(clip.duration)}</small></div><button className="clip-remove" onClick={(e) => { e.stopPropagation(); removeClip(clip.id); }} title="Remove audio"><X size={12} /></button>
                    </div>
                  ))}
                  {trackIndex === 0 && !clips.some((clip) => clip.kind === "audio") && <button className="track-placeholder audio-placeholder" onClick={() => fileInput.current?.click()}><Plus size={14} /> Add audio</button>}
                </div>
              </div>
            ))}
            <div className="timeline-footnote">Clips now have shared timeline positions. Select a clip and adjust Start time in the Inspector to overlap or reposition it.</div>
          </section>
        </section>

        <aside className="right-panel">
          <div className="inspector-heading"><h3>Inspector</h3><Settings2 size={17} /></div>
          {selected ? (
            <div className="inspector-content"><div className="inspector-preview">{selected.kind === "video" ? <video src={selected.url} muted /> : selected.kind === "image" ? <img src={selected.url} alt="" /> : <Music2 size={28} />}</div><div className="inspector-file"><span className="eyebrow">SELECTED CLIP</span><strong>{selected.name}</strong><small>{selected.kind === "video" ? "Video" : selected.kind === "audio" ? "Audio" : "Image"} · {formatTime(selected.duration)}</small></div><div className="inspector-divider" /><div className="property-row"><span>Clip length</span><strong>{formatTime(selected.duration)}</strong></div><div className="property-row"><span>Original length</span><strong>{formatTime(selected.sourceDuration)}</strong></div>{selected.kind !== "image" && <><div className="trim-control"><div className="trim-label"><label htmlFor="trim-start">Start point</label><strong>{formatTime(selected.trimStart)}</strong></div><input id="trim-start" type="range" min="0" max={Math.max(0.1, selected.trimEnd - 0.1)} step="0.1" value={selected.trimStart} onChange={(e) => updateTrim(selected.id, "start", Number(e.target.value))} /></div><div className="trim-control"><div className="trim-label"><label htmlFor="trim-end">End point</label><strong>{formatTime(selected.trimEnd)}</strong></div><input id="trim-end" type="range" min={Math.min(selected.sourceDuration, selected.trimStart + 0.1)} max={selected.sourceDuration} step="0.1" value={selected.trimEnd} onChange={(e) => updateTrim(selected.id, "end", Number(e.target.value))} /></div></>}<div className="inspector-divider" />{selected.kind !== "image" && <><div className="inspector-divider" /><div className="inspector-section-title">Clip audio</div><div className="trim-control"><div className="trim-label"><label htmlFor="clip-volume">Volume</label><strong>{Math.round((selected.volume ?? 1) * 100)}%</strong></div><input id="clip-volume" type="range" min="0" max="1" step="0.01" value={selected.volume ?? 1} onChange={(e) => updateSelectedAudio("volume", Number(e.target.value))} /></div><div className="trim-control"><div className="trim-label"><label htmlFor="clip-fade-in">Fade in</label><strong>{(selected.fadeIn ?? 0).toFixed(1)}s</strong></div><input id="clip-fade-in" type="range" min="0" max={Math.min(10, selected.duration / 2)} step="0.1" value={Math.min(selected.fadeIn ?? 0, selected.duration / 2)} onChange={(e) => updateSelectedAudio("fadeIn", Number(e.target.value))} /></div><div className="trim-control"><div className="trim-label"><label htmlFor="clip-fade-out">Fade out</label><strong>{(selected.fadeOut ?? 0).toFixed(1)}s</strong></div><input id="clip-fade-out" type="range" min="0" max={Math.min(10, selected.duration / 2)} step="0.1" value={Math.min(selected.fadeOut ?? 0, selected.duration / 2)} onChange={(e) => updateSelectedAudio("fadeOut", Number(e.target.value))} /></div><p className="text-tool-note">Applied to this clip's sound during preview.</p></>}<div className="inspector-divider" /><div className="inspector-section-title">Timeline position</div><div className="trim-control"><div className="trim-label"><label htmlFor="clip-position">Start time</label><strong>{formatTime(selected.timelineStart ?? 0)}</strong></div><input id="clip-position" type="range" min="0" max={Math.max(60, totalDuration + 30)} step="0.1" value={selected.timelineStart ?? 0} onChange={(e) => { const start = Number(e.target.value); saveHistory(clips.map((clip) => clip.id === selected.id ? { ...clip, timelineStart: start } : clip)); }} /></div><div className="inspector-section-title">Timeline track</div><div className="track-picker">{[0, 1, 2].map((track) => <button key={track} className={(selected.trackIndex ?? 0) === track ? "active" : ""} onClick={() => moveSelectedTrack(track)}>{selected.kind === "audio" ? "Audio" : "Video"} {track + 1}</button>)}</div><div className="inspector-section-title">Quick actions</div><div className="transform-tools"><div className="inspector-section-title">Transform & crop</div><div className="trim-control"><div className="trim-label"><label htmlFor="clip-rotation">Rotation</label><strong>{rotation}°</strong></div><input id="clip-rotation" type="range" min="-180" max="180" step="1" value={rotation} onChange={(e) => setRotation(Number(e.target.value))} /></div><div className="trim-control"><div className="trim-label"><label htmlFor="clip-scale">Scale</label><strong>{Math.round(scale * 100)}%</strong></div><input id="clip-scale" type="range" min="0.5" max="2.5" step="0.05" value={scale} onChange={(e) => setScale(Number(e.target.value))} /></div><div className="transform-buttons"><button onClick={() => setRotation((value) => (value + 90) % 360)}>Rotate 90°</button><button onClick={() => setFlipHorizontal((value) => !value)}>Flip horizontal</button><button onClick={() => { setRotation(0); setScale(1); setFlipHorizontal(false); }}>Reset</button></div></div>{selected.kind === "video" && <div className="trim-control speed-control"><div className="trim-label"><label htmlFor="clip-speed">Playback speed</label><strong>{playbackRate.toFixed(2)}×</strong></div><input id="clip-speed" type="range" min="0.25" max="2" step="0.05" value={playbackRate} onChange={(e) => { const rate = Number(e.target.value); setPlaybackRate(rate); if (videoRef.current) videoRef.current.playbackRate = rate; }} /><div className="speed-presets">{[0.5, 1, 1.5, 2].map((rate) => <button key={rate} className={playbackRate === rate ? "active" : ""} onClick={() => { setPlaybackRate(rate); if (videoRef.current) videoRef.current.playbackRate = rate; }}>{rate}×</button>)}</div></div>}<button className="inspector-action"><WandSparkles size={16} /> Adjust <span>›</span></button><button className="remove-button" onClick={() => removeClip(selected.id)}>Remove from timeline</button></div>
          ) : <div className="inspector-empty"><Settings2 size={25} /><strong>No clip selected</strong><span>Select a clip to see its properties and editing options.</span></div>}
          <div className="inspector-footer"><Sparkles size={15} /><span>AI editing tools are on the roadmap</span></div>
        </aside>
      </main>
      <footer className="statusbar"><span><span className="status-dot" /> All changes are local in this preview</span><span>NextCut · Early build 0.1</span></footer>
    </div>
  );
}