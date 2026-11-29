"""Download the public pinned model used by the reproducibility experiment."""
import argparse
import concurrent.futures
import hashlib
import os
from pathlib import Path
from urllib.request import urlopen

revision = '22942cb7d7ba4cc81bb4673549ca4d4614469b5e'
base = f'https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/{revision}/'
parser = argparse.ArgumentParser()
parser.add_argument('directory', nargs='?', default='.local/qwen')
root = Path(parser.parse_args().directory)
checks = {'onnx/model_quantized.onnx':'41834041ab1b29eff9fc592f1a29a1844133aea35832ea9fa91682be13016100'}
files=['config.json','tokenizer.json','tokenizer_config.json','generation_config.json',*checks]

def fetch(name):
    target = root / name
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_suffix(target.suffix + '.part')
    digest = hashlib.sha256()
    with urlopen(base + name, timeout=180) as remote, part.open('wb') as out:
        while chunk := remote.read(1024 * 1024):
            digest.update(chunk)
            out.write(chunk)
    if name in checks and digest.hexdigest() != checks[name]:
        part.unlink()
        raise ValueError(f'Unexpected SHA256: {name}')
    os.replace(part,target)
    print(name, target.stat().st_size, flush=True)

with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(fetch, files))
