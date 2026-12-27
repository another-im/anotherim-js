#!/bin/bash
# measure.sh TAG [SECONDS]: what each of the three plays and shows now, all at the same time: $RUN/TAG.txt
. "$(dirname "$0")/lib.sh"; t=$1; n=${2:-10}
pulse; sleep 2; for r in bob vera mona; do c=$r; [ $r = bob ] && c=droid; (rec $c $n snd-$r; podman exec b3g-$c python3 /kit/hear.py /run3/snd-$r.wav > $LIVE/hear-$r.txt) & see $r >/dev/null & done; wait; hush
mkdir -p $RUN/$t; cp $LIVE/{hear,see}-{bob,vera,mona}.txt $RUN/$t/; for r in bob vera mona; do cp $LIVE/see-$r-{0,3}.png $LIVE/snd-$r.wav $RUN/$t/ 2>/dev/null; done
python3 $K/table.py $RUN/$t ${3:+"$3"}
