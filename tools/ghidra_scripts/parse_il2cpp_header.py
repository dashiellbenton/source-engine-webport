# @runtime PyGhidra
# Parse Il2CppInspector's il2cpp-types.h into the current program's data type manager.
import os
from ghidra.app.util.cparser.C import CParserUtils
from ghidra.program.model.data import FileDataTypeManager

hdr = os.environ.get("IL2CPP_HEADER")
dtm = currentProgram.getDataTypeManager()
# Il2CppInspector headers are self-contained; feed them with no include paths.
args = ["-D_GHIDRA_", "-D_IDA_"]
res = CParserUtils.parseHeaderFiles([], [hdr], [], args, dtm, monitor)
print("header parse result:", res.successful() if hasattr(res, "successful") else res)
print("datatype count:", dtm.getDataTypeCount(True))
