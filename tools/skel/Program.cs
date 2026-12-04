// Skeletonize AssetRipper's IL2CPP C# output: keep every declaration (types, fields, attributes,
// signatures) and replace every executable body with a stub, so the project compiles and the
// serialized data still binds. Bodies already marked "// reconstructed from IL2CPP" are left alone.
//
//   skel <dir-or-file> ...
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using static Microsoft.CodeAnalysis.CSharp.SyntaxFactory;

int files = 0, bodies = 0;
bool safe = args.Length > 0 && args[0] == "--safe";
if (safe) args = args.Skip(1).ToArray();
foreach (var arg in args)
{
    var paths = Directory.Exists(arg)
        ? Directory.EnumerateFiles(arg, "*.cs", SearchOption.AllDirectories)
        : new[] { arg };
    foreach (var p in paths)
    {
        var text = File.ReadAllText(p);
        if (text.Contains("// reconstructed from IL2CPP")) continue;
        var tree = CSharpSyntaxTree.ParseText(text, new CSharpParseOptions(LanguageVersion.Preview));
        CSharpSyntaxRewriter rw0 = safe ? new SafeStubber() : new Stubber();
        var rw = rw0;
        var root = rw.Visit(tree.GetRoot());
        int cnt = rw is Stubber st ? st.Count : ((SafeStubber)rw).Count;
        if (cnt == 0) continue;
        File.WriteAllText(p, root.ToFullString());
        files++; bodies += cnt;
    }
}
Console.WriteLine($"[skel] {bodies} bodies stubbed in {files} files");

class Stubber : CSharpSyntaxRewriter
{
    public int Count;
    static readonly BlockSyntax Throw = (BlockSyntax)ParseStatement("{ throw new System.NotImplementedException(); }");

    static bool Real(BlockSyntax b) => b != null;

    SyntaxNode StubBody<T>(T node, BlockSyntax body, ArrowExpressionClauseSyntax arrow,
        Func<T, BlockSyntax, T> withBody, Func<T, T> clearArrow) where T : SyntaxNode
    {
        if (body == null && arrow == null) return node;
        Count++;
        var n = clearArrow(node);
        return withBody(n, Throw.WithTriviaFrom((SyntaxNode)body ?? arrow));
    }

    public override SyntaxNode VisitMethodDeclaration(MethodDeclarationSyntax n)
    {
        if (n.Body == null && n.ExpressionBody == null) return n;
        Count++;
        var trail = n.SemicolonToken.TrailingTrivia;
        return n.WithExpressionBody(null).WithSemicolonToken(default).WithBody(Throw.WithTrailingTrivia(trail).WithLeadingTrivia(ElasticCarriageReturnLineFeed));
    }
    public override SyntaxNode VisitConstructorDeclaration(ConstructorDeclarationSyntax n)
    {
        if (n.Body == null && n.ExpressionBody == null) return n;
        Count++;
        // a ctor body is kept empty (not throwing): Unity constructs serialized objects and
        // AssetRipper keeps field initializers on the field declarations.
        var init = n.Initializer;
        // struct ctors must assign every field (C# 9): chain to the default ctor
        if (init == null && n.Parent is StructDeclarationSyntax && !n.Modifiers.Any(SyntaxKind.StaticKeyword))
            init = ConstructorInitializer(SyntaxKind.ThisConstructorInitializer, ArgumentList());
        return n.WithExpressionBody(null).WithSemicolonToken(default).WithInitializer(init)
                .WithBody(Block().WithLeadingTrivia(ElasticCarriageReturnLineFeed));
    }
    public override SyntaxNode VisitDestructorDeclaration(DestructorDeclarationSyntax n)
    {
        if (n.Body == null && n.ExpressionBody == null) return n;
        Count++;
        return n.WithExpressionBody(null).WithSemicolonToken(default).WithBody(Block());
    }
    public override SyntaxNode VisitOperatorDeclaration(OperatorDeclarationSyntax n)
    {
        if (n.Body == null && n.ExpressionBody == null) return n;
        Count++;
        return n.WithExpressionBody(null).WithSemicolonToken(default).WithBody(Throw);
    }
    public override SyntaxNode VisitConversionOperatorDeclaration(ConversionOperatorDeclarationSyntax n)
    {
        if (n.Body == null && n.ExpressionBody == null) return n;
        Count++;
        return n.WithExpressionBody(null).WithSemicolonToken(default).WithBody(Throw);
    }
    public override SyntaxNode VisitAccessorDeclaration(AccessorDeclarationSyntax n)
    {
        if (n.Body == null && n.ExpressionBody == null) return n;
        Count++;
        return n.WithExpressionBody(null).WithSemicolonToken(default).WithBody(Throw);
    }
    public override SyntaxNode VisitPropertyDeclaration(PropertyDeclarationSyntax n)
    {
        if (n.ExpressionBody != null)
        {
            Count++;
            return n.WithExpressionBody(null).WithSemicolonToken(default)
                .WithAccessorList(AccessorList(List(new[] {
                    AccessorDeclaration(SyntaxKind.GetAccessorDeclaration, Throw) })));
        }
        return base.VisitPropertyDeclaration(n);
    }
    public override SyntaxNode VisitIndexerDeclaration(IndexerDeclarationSyntax n)
    {
        if (n.ExpressionBody != null)
        {
            Count++;
            return n.WithExpressionBody(null).WithSemicolonToken(default)
                .WithAccessorList(AccessorList(List(new[] {
                    AccessorDeclaration(SyntaxKind.GetAccessorDeclaration, Throw) })));
        }
        return base.VisitIndexerDeclaration(n);
    }
    // nested types, fields, attributes: untouched
}

// Turns `{ throw new System.NotImplementedException(); }` stubs into
// `{ StubHit.Log("Type.Member"); return default; }` so unreconstructed code degrades instead of crashing.
class SafeStubber : CSharpSyntaxRewriter
{
    public int Count;
    static bool IsStub(BlockSyntax b) => b != null && b.Statements.Count == 1 && b.Statements[0] is ThrowStatementSyntax t
        && t.Expression is ObjectCreationExpressionSyntax o && o.Type.ToString().EndsWith("NotImplementedException");
    static string Owner(SyntaxNode n)
    {
        var t = n.Ancestors().OfType<BaseTypeDeclarationSyntax>().FirstOrDefault();
        return t?.Identifier.Text ?? "?";
    }
    BlockSyntax Make(SyntaxNode n, string member, bool returns)
    {
        Count++;
        var name = (Owner(n) + "." + member).Replace("\"", "");
        var txt = returns ? $"{{ StubHit.Log(\"{name}\"); return default; }}" : $"{{ StubHit.Log(\"{name}\"); }}";
        return (BlockSyntax)ParseStatement(txt);
    }
    public override SyntaxNode VisitMethodDeclaration(MethodDeclarationSyntax n)
    {
        if (!IsStub(n.Body)) return base.VisitMethodDeclaration(n);
        bool ret = n.ReturnType.ToString() != "void" && !(n.ReturnType.ToString() == "IEnumerator" && false);
        if (n.Modifiers.Any(SyntaxKind.AbstractKeyword)) return n;
        // out parameters must be assigned
        var outs = n.ParameterList.Parameters.Where(p => p.Modifiers.Any(SyntaxKind.OutKeyword)).ToList();
        var b = Make(n, n.Identifier.Text, ret);
        if (outs.Count > 0)
        {
            var st = outs.Select(p => ParseStatement($"{p.Identifier.Text} = default;")).ToList();
            b = b.WithStatements(b.Statements.InsertRange(1, st));
        }
        return n.WithBody(b.WithTriviaFrom(n.Body));
    }
    public override SyntaxNode VisitAccessorDeclaration(AccessorDeclarationSyntax n)
    {
        if (!IsStub(n.Body)) return base.VisitAccessorDeclaration(n);
        var prop = n.Ancestors().FirstOrDefault(a => a is BasePropertyDeclarationSyntax);
        string pname = prop is PropertyDeclarationSyntax pd ? pd.Identifier.Text : prop is IndexerDeclarationSyntax ? "this[]" : prop is EventDeclarationSyntax ed ? ed.Identifier.Text : "?";
        bool ret = n.Keyword.IsKind(SyntaxKind.GetKeyword);
        return n.WithBody(Make(n, n.Keyword.Text + "_" + pname, ret).WithTriviaFrom(n.Body));
    }
    public override SyntaxNode VisitOperatorDeclaration(OperatorDeclarationSyntax n)
    {
        if (!IsStub(n.Body)) return base.VisitOperatorDeclaration(n);
        return n.WithBody(Make(n, "op_" + n.OperatorToken.Text, true).WithTriviaFrom(n.Body));
    }
    public override SyntaxNode VisitConversionOperatorDeclaration(ConversionOperatorDeclarationSyntax n)
    {
        if (!IsStub(n.Body)) return base.VisitConversionOperatorDeclaration(n);
        return n.WithBody(Make(n, "op_Implicit", true).WithTriviaFrom(n.Body));
    }
}
