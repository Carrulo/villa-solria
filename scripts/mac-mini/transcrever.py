"""Villa Solria WhatsApp — transcrição LOCAL de um áudio recebido (OS ticket #34; cópia do do WhatsApp pessoal). Corre no Mac mini com o Parakeet v3
(multilingue, MLX) já em cache para o agente-voz; nada sai da máquina. Recebe um WAV 16 kHz mono (afconvert) e
escreve o texto no stdout. Uso: <python do agente-voz> -I transcrever.py ficheiro.wav"""
import sys
import wave

import mlx.core as mx
import numpy as np
from parakeet_mlx import from_pretrained
from parakeet_mlx.audio import get_logmel

with wave.open(sys.argv[1], "rb") as w:
    if w.getframerate() != 16000 or w.getnchannels() != 1 or w.getsampwidth() != 2:
        sys.exit("formato inesperado")
    pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
if len(pcm) > 16000 * 60 * 15:
    pcm = pcm[: 16000 * 60 * 15]  # máx. 15 min

modelo = from_pretrained("mlx-community/parakeet-tdt-0.6b-v3")
audio = mx.array(pcm.astype(np.float32) / 32768.0)
partes = []
passo = 16000 * 60  # pedaços de 1 min
for i in range(0, len(pcm), passo):
    mel = get_logmel(audio[i : i + passo], modelo.preprocessor_config)
    r = modelo.generate(mel)
    partes.append((r[0].text if isinstance(r, list) else r.text).strip())
print(" ".join(p for p in partes if p))
