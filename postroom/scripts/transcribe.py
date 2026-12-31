# Writes down what is said in a video: python transcribe.py <file> <whisper folder> [language, or auto]. Prints {"text", "words": [[second, word], …]}.
# The model is already on the disk (whisper-setup.sh); nothing is sent anywhere.
import json, os, subprocess, sys
os.environ["HF_HUB_OFFLINE"] = "1"
import numpy as np
from faster_whisper import WhisperModel
src, home = sys.argv[1], sys.argv[2]
lang = sys.argv[3] if len(sys.argv) > 3 else "hi"
m = WhisperModel(os.path.join(home, "model"), device="cpu", compute_type="int8", cpu_threads=2)
pcm = subprocess.run(["ffmpeg", "-v", "error", "-t", "180", "-i", src, "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout
seg, _ = m.transcribe(np.frombuffer(pcm, np.float32), language=None if lang == "auto" else lang, beam_size=1, vad_filter=True, word_timestamps=True, condition_on_previous_text=False)
lines, words = [], []
for s in seg:
    lines.append(s.text.strip())
    words += [[round(w.start, 2), w.word.strip()] for w in s.words or []]
print(json.dumps({"text": "\n".join(x for x in lines if x), "words": words}, ensure_ascii=False))
