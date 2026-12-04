// reconstructed from IL2CPP — web port helper: logs (once) each not-yet-reconstructed member that runs.
using System.Collections.Generic;

internal static class StubHit
{
	private static readonly HashSet<string> seen = new HashSet<string>();

	public static void Log(string member)
	{
		if (seen.Add(member))
		{
			UnityEngine.Debug.LogWarning("[IL2CPP-STUB] " + member);
		}
	}
}
