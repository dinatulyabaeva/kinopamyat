"""Assemble a whitelist-only downloadable source archive and a clonable HTTP Git mirror."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

root=Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--snapshot-only', action='store_true',
                    help='Build the archive using the dependencies already installed by the caller.')
args = parser.parse_args()
if os.environ.get('RENDER') == 'true' and not args.snapshot_only:
    # This script is also the Build Command configured on existing Render deployments.
    subprocess.run(['npm', 'ci', '--omit=dev', '--omit=optional', '--no-audit', '--no-fund'],
                   cwd=root, check=True)

out=root/'.publish'
out.mkdir(exist_ok=True)
staging=out/'source'
if staging.exists():
    shutil.rmtree(staging)
staging.mkdir()
dirs=['backend','coursekit','data','docs','evaluation','model','scripts','site','tests','ui']
files=[root/n for n in ['README.md','package.json','package-lock.json','server.mjs','.gitignore','.env.example'] if (root/n).is_file()]
for name in dirs:
    folder=root/name
    files.extend(p for p in folder.rglob('*') if p.is_file() and '__pycache__' not in p.parts and not p.name.startswith('.') and not p.name.endswith(('.tmp','.pyc')))
# Never include operator-provided datasets, model weights, logs or credentials.
for src in files:
    rel=src.relative_to(root).parts
    if rel[:2] == ('evaluation','catalog100') and src.relative_to(root/'evaluation'/'catalog100').as_posix() not in {
        'README.md','cases.json','fixture-sha256.json','run.mjs','metrics.mjs','course.py','report.py',
        'results/manifest.json','results/free-manifest.json','results/alice-manifest.json',
        'results/summary.json','results/records.jsonl.gz','results/success.svg'
    }:
        continue
    if rel[:2] == ('evaluation','fresh') and (len(rel) != 3 or src.name not in {
        'README.md','cases.json','blind.json','fixture.sha256','ratings.json','review.py','run.mjs',
        'run.json','course.json','report.json','ratings-second.json','report-second.json'
    }):
        continue
    if rel[:2] == ('evaluation','watch') and (len(rel) != 3 or src.name not in {
        'README.md','cases.json','logic.json','run.mjs','general-assistant.json','report.json',
        'before-logic.json','report-logic.json','report-current.json'
    }):
        continue
    if rel[:2]==('evaluation','results') and (len(rel)<3 or rel[2] not in {'llm','control','controls'} or 'responses' in rel):
        continue
    if rel[:3]==('evaluation','v2','results') and (len(rel)<5 or rel[3] not in {'qwen','development','qwen-v21','defense-dec6'} or rel[4] not in {'manifest.json','summary.json','responses.jsonl.gz'}):
        continue
    if 'data'==src.relative_to(root).parts[0] and src.name not in ['catalog.json','README.md','watch-catalog.json','watch-offers.json','watch-sources.md','wikidata-catalog.json','wikidata-import-manifest.json']:
        continue
    if src.relative_to(root).parts[0]=='coursekit' and src.suffix not in {'.py','.md','.mjs'} and src.name not in {'synthetic-smoke.json','public-40-summary.json'}:
        continue
    dest=staging/src.relative_to(root)
    dest.parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(src,dest)
with zipfile.ZipFile(out/'source.zip','w',compression=zipfile.ZIP_DEFLATED,compresslevel=9) as archive:
    for file in sorted(staging.rglob('*')):
        if file.is_file():
            archive.write(file,'kinopamyat/'+file.relative_to(staging).as_posix())
readable=sorted(p.relative_to(staging).as_posix() for p in staging.rglob('*') if p.is_file() and p.suffix not in ['.webp','.png','.svg','.gz','.pdf'] and '/responses/' not in p.as_posix() and p.name!='package-lock.json')
(out/'tree.json').write_text(json.dumps(readable,ensure_ascii=False))
def run(args,work=None,**kwargs):
    subprocess.run(args,cwd=work,check=True,stdout=subprocess.DEVNULL,**kwargs)
with tempfile.TemporaryDirectory() as tmp:
    temp=Path(tmp)
    mirror=out/'repo.git'
    checkout=temp/'checkout'
    if mirror.is_dir():
        run(['git','clone','-q',str(mirror),str(checkout)])
        # Remove files from an older release that are no longer public.
        run(['git','rm','-q','-r','--ignore-unmatch','.'],checkout)
    else:
        run(['git','init','-q','-b','main',str(checkout)])
    shutil.copytree(staging,checkout,dirs_exist_ok=True)
    run(['git','add','-A'],checkout)
    # Anonymous project attribution. Preserve the project's complete public snapshot offline.
    if subprocess.run(['git','diff','--cached','--quiet'],cwd=checkout).returncode:
        run(['git','-c','user.name=Kinopamyat','-c','user.email=project@localhost','-c','commit.gpgSign=false','commit','-qm','Учебный сервис, исходные данные и воспроизводимая оценка'],checkout)
    mirror=out/'repo.git'
    if mirror.exists():shutil.rmtree(mirror)
    run(['git','clone','--quiet','--bare','--no-local',str(checkout),str(mirror)])
    run(['git','--git-dir='+str(mirror),'repack','-ad'])
    run(['git','--git-dir='+str(mirror),'update-server-info'])
print('source.zip', (out/'source.zip').stat().st_size,'bytes;',len(files),'files')
