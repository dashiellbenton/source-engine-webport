# tour.sh name: visit fixed sp_a1_intro1 spots and screenshot each to logs/tour_<name>_<n>.png
D=$(dirname $0); N=${1:-t}; i=0
while read x y z p yw; do
  [ -z "$x" ] && continue; i=$((i+1))
  bash $D/visit.sh $x $y $z $p $yw >/dev/null; sleep 2
  curl -s --max-time 20 "127.0.0.1:8799/shot?path=$PWD/logs/tour_${N}_$i.png" >/dev/null; echo "$i: $x $y $z $p $yw"
done <<'P'
-8560 1760 30 -10 0
-8420 1720 30 -5 170
-832 4500 2672 0 -90
-500 4250 2672 0 180
-1264 4200 2680 0 90
-1000 4600 2672 0 -45
-688 3850 2672 0 -90
-688 3200 2600 0 90
P
python3 - "$N" <<'PY'
import sys,glob
from PIL import Image
n=sys.argv[1]; fs=sorted(glob.glob(f'logs/tour_{n}_*.png'),key=lambda f:int(f.split('_')[-1][:-4]))
ims=[Image.open(f).crop((0,52,1280,792)).resize((640,370)) for f in fs]
W=Image.new('RGB',(1280,370*((len(ims)+1)//2)))
for k,im in enumerate(ims): W.paste(im,((k%2)*640,(k//2)*370))
W.save(f'logs/tour_{n}.png')
PY
