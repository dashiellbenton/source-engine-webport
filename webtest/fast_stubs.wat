;; The lifted libraries reach host functions by calling stub addresses, which the lifted code hands to its `unresolved` import. Every such
;; call used to cross into JavaScript (client_lift.js / server_move.js `unresolved`), thousands of times a frame. This module sits in front
;; of that import: stubs the page marks with an op here (memcpy, strcmp, split-screen queries, ...) run in wasm, the rest go on to the
;; JavaScript handler (`slow`). Ops are per stub index, one byte each, in guest memory at `ops`; op 6 and 7 read a word per stub at
;; `values`. A stub is entered with the return address at esp and arguments above it, and leaves eax set (when it returns a value) and
;; esp past the return address, as the JavaScript handler does.
;; Built by webtest/build.sh (wat2wasm --enable-threads) into the page.
(module
  (import "env" "memory" (memory 1 65536 shared))
  (import "regs" "esp" (global $esp (mut i32)))
  (import "regs" "eax" (global $eax (mut i32)))
  (import "env" "slow" (func $slow (param i32)))
  (global $base (mut i32) (i32.const 0))
  (global $step (mut i32) (i32.const 16))
  (global $count (mut i32) (i32.const 0))
  (global $ops (mut i32) (i32.const 0))
  (global $values (mut i32) (i32.const 0))

  (func (export "setup") (param $base i32) (param $step i32) (param $count i32) (param $ops i32) (param $values i32)
    (global.set $base (local.get $base)) (global.set $step (local.get $step)) (global.set $count (local.get $count))
    (global.set $ops (local.get $ops)) (global.set $values (local.get $values)))

  (func $arg (param $n i32) (result i32)
    (i32.load (i32.add (global.get $esp) (i32.add (i32.const 4) (i32.shl (local.get $n) (i32.const 2))))))

  (func $lower (param $c i32) (result i32)
    (select (i32.add (local.get $c) (i32.const 32)) (local.get $c)
      (i32.lt_u (i32.sub (local.get $c) (i32.const 65)) (i32.const 26))))

  ;; strcmp / strcasecmp: -1, 0 or 1, comparing unsigned bytes (as the JavaScript versions do)
  (func $cmp (param $a i32) (param $b i32) (param $fold i32) (result i32)
    (local $x i32) (local $y i32)
    (loop $next
      (local.set $x (i32.load8_u (local.get $a)))
      (local.set $y (i32.load8_u (local.get $b)))
      (if (local.get $fold) (then (local.set $x (call $lower (local.get $x))) (local.set $y (call $lower (local.get $y)))))
      (if (i32.ne (local.get $x) (local.get $y))
        (then (return (select (i32.const -1) (i32.const 1) (i32.lt_u (local.get $x) (local.get $y))))))
      (if (i32.eqz (local.get $x)) (then (return (i32.const 0))))
      (local.set $a (i32.add (local.get $a) (i32.const 1)))
      (local.set $b (i32.add (local.get $b) (i32.const 1)))
      (br $next))
    (i32.const 0))

  (func (export "unresolved") (param $a i32)
    (local $i i32) (local $op i32) (local $p i32) (local $n i32)
    (local.set $i (i32.div_u (i32.sub (local.get $a) (global.get $base)) (global.get $step)))
    (if (i32.or (i32.lt_u (local.get $a) (global.get $base)) (i32.ge_u (local.get $i) (global.get $count)))
      (then (call $slow (local.get $a)) (return)))
    (local.set $op (i32.load8_u (i32.add (global.get $ops) (local.get $i))))
    (block $done
      (block $op10 (block $op9 (block $op8 (block $op7 (block $op6 (block $op5 (block $op4 (block $op3 (block $op2 (block $op1 (block $op0
        (br_table $op0 $op1 $op2 $op3 $op4 $op5 $op6 $op7 $op8 $op9 $op10 $op0 (local.get $op)))
        ;; 0: the JavaScript handler
        (call $slow (local.get $a)) (return))
        ;; 1: memcpy / memmove (dst, src, n) -> dst
        (memory.copy (call $arg (i32.const 0)) (call $arg (i32.const 1)) (call $arg (i32.const 2)))
        (global.set $eax (call $arg (i32.const 0))) (br $done))
        ;; 2: memset (dst, byte, n) -> dst
        (memory.fill (call $arg (i32.const 0)) (call $arg (i32.const 1)) (call $arg (i32.const 2)))
        (global.set $eax (call $arg (i32.const 0))) (br $done))
        ;; 3: strlen (s)
        (local.set $p (call $arg (i32.const 0)))
        (local.set $n (local.get $p))
        (block $end (loop $scan (br_if $end (i32.eqz (i32.load8_u (local.get $n)))) (local.set $n (i32.add (local.get $n) (i32.const 1))) (br $scan)))
        (global.set $eax (i32.sub (local.get $n) (local.get $p))) (br $done))
        ;; 4: strcmp (a, b)
        (global.set $eax (call $cmp (call $arg (i32.const 0)) (call $arg (i32.const 1)) (i32.const 0))) (br $done))
        ;; 5: strcasecmp (a, b)
        (global.set $eax (call $cmp (call $arg (i32.const 0)) (call $arg (i32.const 1)) (i32.const 1))) (br $done))
        ;; 6: a constant
        (global.set $eax (i32.load (i32.add (global.get $values) (i32.shl (local.get $i) (i32.const 2))))) (br $done))
        ;; 7: the word at an address (a value the page keeps in guest memory)
        (global.set $eax (i32.load (i32.load (i32.add (global.get $values) (i32.shl (local.get $i) (i32.const 2)))))) (br $done))
        ;; 8: ThreadInterlockedAssignIf64 (p, value lo, value hi, comparand lo, comparand hi) -> stored
        (local.set $p (call $arg (i32.const 0)))
        (if (i32.and (i32.eq (i32.load (local.get $p)) (call $arg (i32.const 3))) (i32.eq (i32.load offset=4 (local.get $p)) (call $arg (i32.const 4))))
          (then (i32.store (local.get $p) (call $arg (i32.const 1))) (i32.store offset=4 (local.get $p) (call $arg (i32.const 2))) (global.set $eax (i32.const 1)))
          (else (global.set $eax (i32.const 0))))
        (br $done))
        ;; 9: toupper (c)
        (local.set $n (call $arg (i32.const 0)))
        (global.set $eax (select (i32.sub (local.get $n) (i32.const 32)) (local.get $n) (i32.lt_u (i32.sub (local.get $n) (i32.const 97)) (i32.const 26)))) (br $done))
      ;; 10: tolower (c)
      (global.set $eax (call $lower (call $arg (i32.const 0)))))
    (global.set $esp (i32.add (global.get $esp) (i32.const 4))))
)
