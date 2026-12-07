// Keeps the native heap below the lifted libraries' fixed regions. The page's memory is one fixed 2047 MB block; the lifted shader
// library, client and server live at fixed addresses from 0x60000000 up (webtest/lifted.js, client_lift.js, server_move.js), outside
// the allocator's knowledge. Without this cap the heap's top grew past 0x60000000 after about 40 maps in one session and overwrote
// the lifted code's dispatch tables and images ("call to an address that is not a function", random crashes much later).
// Linked with -Wl,--wrap=sbrk (webtest/build.sh), so every caller, the allocator in libc included, comes here.
#include <emscripten/heap.h>
#include <emscripten/em_asm.h>
#include <errno.h>
#include <stdint.h>
#include <mimalloc.h>

#define HEAP_CAP 0x60000000u

void *__wrap_sbrk(intptr_t increment)
{
	uintptr_t *ptr = emscripten_get_sbrk_ptr();
	uintptr_t old = __atomic_load_n(ptr, __ATOMIC_SEQ_CST);
	for (;;)
	{
		uintptr_t next = old + (uintptr_t)increment;
		if (increment > 0 && (next < old || next > HEAP_CAP))
		{
			static int warned;
			if (!__atomic_exchange_n(&warned, 1, __ATOMIC_SEQ_CST))
				EM_ASM({ console.warn('native heap full: kept below the lifted regions at 0x60000000 (asked for ' + $0 + ' more bytes)'); }, (int)increment);
			errno = ENOMEM;
			return (void *)-1;
		}
		if (increment < 0 && next > old)
		{
			errno = ENOMEM;
			return (void *)-1;
		}
		if (__atomic_compare_exchange_n(ptr, &old, next, 0, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST))
		{
			// Large steps of the heap's top, with who asked: the allocations that decide whether a playthrough fits
			if (increment >= (32 << 20))
				EM_ASM({ console.warn('native heap grew ' + ($0 >>> 20) + ' MB to ' + ($1 >>> 20) + ' MB: ' + new Error().stack.split('\n').slice(2, 14).join(' | ')); }, (int)increment, (int)next);
			return (void *)old;
		}
	}
}

// mimalloc on wasm reserves 32 MiB arenas and doubles their size after every 8 (132 MB, then 264 MB steps late in a session); arenas
// are never given back, so a playthrough's heap top kept climbing to the cap. Instead, reserve one arena at startup that reaches up
// to the cap (less a margin for emmalloc's own direct users): mimalloc then reuses freed level memory inside it and never needs a
// second, doubled arena. The pages are only touched as they're used.
#define HEAP_MARGIN (48u << 20)
__attribute__((constructor(101))) static void one_heap_arena(void)
{
	uintptr_t top = __atomic_load_n(emscripten_get_sbrk_ptr(), __ATOMIC_SEQ_CST);
	if (top + HEAP_MARGIN + (256u << 20) < HEAP_CAP)
		mi_reserve_os_memory((HEAP_CAP - HEAP_MARGIN - top) & ~((4u << 20) - 1), false, false);
}
