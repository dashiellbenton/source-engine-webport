#!/bin/bash
# Repro for "held object drops going through a portal" (original Portal, testchmb_a_00 chamber 01's fixed portals): spawns a cube
# in front of the orange portal, picks it up, walks through, then prints the HELDDBG/console lines and whether the player still holds it.
#   tools/p2/repro_held.sh [screenshot dir]        (headless page on ?game=portal must be up: tools/p2/headless.mjs)
cd "$(dirname "$0")/../.." || exit 1
C=tools/p2/cmd.sh; D=${1:-/tmp}
$C "map testchmb_a_00"; sleep 30
$C "sv_cheats 1" "notarget" "setpos -1088 -470 576" "setang 50 270 0"; sleep 2
$C "prop_physics_create props/metal_box"; sleep 2
$C "+use"; sleep 0.3; $C "-use"; sleep 1
$C "setang 0 270 0"; sleep 1
curl -s "127.0.0.1:${HEADLESS_PORT:-8799}/shot?path=$D/held_before.jpg" > /dev/null
n0=$(curl -s "127.0.0.1:${HEADLESS_PORT:-8799}/console?n=100000" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).length))')
$C "+forward"; sleep 3; $C "-forward"; sleep 1
curl -s "127.0.0.1:${HEADLESS_PORT:-8799}/shot?path=$D/held_after.jpg" > /dev/null
curl -s "127.0.0.1:${HEADLESS_PORT:-8799}/console?n=100000" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const l=JSON.parse(s).slice('"$n0"');console.log(l.filter(x=>!/getrusage|texParameter/.test(x)).map(x=>x.trim()).join("\n"))})'
