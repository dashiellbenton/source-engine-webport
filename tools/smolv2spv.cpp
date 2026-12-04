// smolv2spv: decode a SMOL-V blob (Unity-compressed SPIR-V) to standard SPIR-V.
// usage: smolv2spv in.smolv out.spv
#include "smol-v/source/smolv.h"
#include <cstdio>
#include <vector>

int main(int argc, char** argv)
{
    if (argc < 3) { fprintf(stderr, "usage: %s in.smolv out.spv\n", argv[0]); return 1; }
    FILE* f = fopen(argv[1], "rb");
    if (!f) { fprintf(stderr, "cannot open %s\n", argv[1]); return 1; }
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    std::vector<uint8_t> smol(sz);
    fread(smol.data(), 1, sz, f);
    fclose(f);

    size_t spvSize = smolv::GetDecodedBufferSize(smol.data(), smol.size());
    if (spvSize == 0) { fprintf(stderr, "not a SMOL-V blob\n"); return 2; }
    std::vector<uint8_t> spv(spvSize);
    if (!smolv::Decode(smol.data(), smol.size(), spv.data(), spvSize))
    { fprintf(stderr, "decode failed\n"); return 3; }

    FILE* o = fopen(argv[2], "wb");
    fwrite(spv.data(), 1, spv.size(), o);
    fclose(o);
    return 0;
}
