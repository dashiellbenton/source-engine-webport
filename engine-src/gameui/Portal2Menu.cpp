//========= Port code, not Valve's ============//
// Portal 2's real menus are BaseModUI, inside its client library. Until that runs, this panel stands in: it lays out the main
// and pause menus and their dialogs from Portal 2's own resource/ui/basemodui/*.res, colours and fonts from
// basemodui_scheme.res, and carries out their commands with the fork's engine. Everything it shows is read from the player's
// install at run time. What each control does lives in the client library, so the tables here are this port's own.
//=============================================//
#ifdef __EMSCRIPTEN__
#include "BasePanel.h"
#include "Portal2Menu.h"
#include "GameUI_Interface.h"
#include "EngineInterface.h"
#include "KeyValues.h"
#include "filesystem.h"
#include "icvar.h"
#include "inputsystem/iinputsystem.h"
#include "vgui/IInput.h"
#include "vgui/ILocalize.h"
#include "vgui/IScheme.h"
#include "vgui/ISurface.h"
#include "vgui/IVGui.h"
#include "vgui_controls/Button.h"
#include "tier1/strtools.h"
#include "tier1/utlbuffer.h"
#include "tier1/utldict.h"
#include "tier1/utlstring.h"
#include <emscripten.h>
#include "tier0/memdbgon.h"

using namespace vgui;

static const char *const k_MainMenuRes = "resource/ui/basemodui/mainmenu.res";
static const char *const k_PauseMenuRes = "resource/ui/basemodui/ingamemainmenu.res";
static const char *const k_SchemeRes = "resource/basemodui_scheme.res";

static int Scale(int v) { return vgui::scheme()->GetProportionalScaledValue(v); }

// Commands in Portal 2's layout files that this port can carry out. Anything else shows greyed out.
static const char *MapCommand(const char *cmd)
{
	static const struct { const char *from, *to; } s_map[] = {
		{ "SoloPlay", "dlg:singleplayer" },
		{ "Options", "dlg:options" },
		{ "Audio", "dlg:audio" },
		{ "Video", "dlg:video" },
		{ "KeyboardMouse", "dlg:keyboardmouse" },
		{ "ShowAdvanced", "dlg:advancedvideo" },
		{ "OpenNewGameDialog", "dlg:newgamedialog" },
		{ "OpenLoadGameDialog", "webload" },
		{ "OpenSaveGameDialog", "websave" },
		{ "BtnContinueGame", "latest" },
		{ "LoadLastSave", "dlg:confirmload" },
		{ "ReturnToGame", "ResumeGame" },
		{ "ExitToMainMenu", "dlg:confirmexit" },
	};
	for (int i = 0; i < ARRAYSIZE(s_map); i++)
		if (!Q_stricmp(cmd, s_map[i].from))
			return s_map[i].to;
	return NULL;
}

static bool AnySaveExists()
{
	FileFindHandle_t h;
	const bool found = g_pFullFileSystem->FindFirstEx("save/*.sav", "MOD", &h) != NULL;
	g_pFullFileSystem->FindClose(h);
	return found;
}

// Commands that need a save to act on show greyed without one.
static const char *MapCommandIfUsable(const char *cmd)
{
	const char *mapped = MapCommand(cmd);
	// In a level there's always an autosave from entering it, though it may not be written yet when the menu builds
	return mapped && !Q_stricmp(mapped, "latest") && !GameUI().IsInLevel() && !AnySaveExists() ? NULL : mapped;
}

// A list button's console variable and values. Display modes and resolution stay greyed out: the page decides those.
struct ListOption_t { const char *button, *cvar, *values[2]; };
static const ListOption_t s_listOptions[] = {
	{ "DrpMouseYInvert", "m_pitch", { "0.022", "-0.022" } },
	{ "DrpRawMouse", "m_rawinput", { "0", "1" } },
	{ "DrpMouseAcceleration", "m_customaccel", { "0", "3" } },
	{ "DrpDeveloperConsole", "con_enable", { "0", "1" } },
	{ "DrpCaptioning", "closecaption", { "0", "1" } },
	{ "DrpVSync", "mat_vsync", { "0", "1" } },
};

// Portal 2's slider layouts name a variable but no label; the client sets it in code.
static const struct { const char *slider, *token; } s_sliderLabels[] = {
	{ "SldGameVolume", "#GameUI_SoundEffectVolume" },
	{ "SldMusicVolume", "#GameUI_MusicVolume" },
	{ "SldBrightness", "#GameUI_Brightness" },
	{ "SldMouseSensitivity", "#GameUI_MouseSensitivity" },
	{ "SldMouseAcceleration", "#GameUI_MouseAcceleration" },
};

// First map of each chapter, from memory of the game; the install's cfg/chapter*.cfg still name maps from before release.
static const char *const k_ChapterMaps[] = { "sp_a1_intro1", "sp_a2_laser_intro", "sp_a2_sphere_peek", "sp_a2_column_blocker", "sp_a2_bts3", "sp_a3_00", "sp_a3_speed_ramp", "sp_a4_intro", "sp_a4_finale1" };

static void Localized(const char *token, wchar_t *out, int outBytes)
{
	const wchar_t *found = g_pVGuiLocalize->Find(token);
	if (found)
		V_wcsncpy(out, found, outBytes);
	else
		g_pVGuiLocalize->ConvertANSIToUnicode(token, out, outBytes);
}

static int MenuTexture(const char *material)
{
	static CUtlDict<int, int> s_textures;
	int i = s_textures.Find(material);
	if (i == s_textures.InvalidIndex())
	{
		const int id = surface()->CreateNewTextureID();
		surface()->DrawSetTextureFile(id, material, false, false);
		i = s_textures.Insert(material, id);
	}
	return s_textures[i];
}

// Portal 2's dialog background, built from its tile textures. The first row is the title tab, only tabCols wide; pass tabCols = cols for a plain block.
// Names and defaults as in Portal 2's client. A tile flips over ui_transition_time and starts ui_transition_time * ui_transition_delay after the
// one before it; each row starts one step after the row above, so a diagonal wave crosses the dialog. How the real tile's rotation looks is approximated by a horizontal squeeze.
static ConVar ui_transition_effect("ui_transition_effect", "1", FCVAR_ARCHIVE);
static ConVar ui_transition_time("ui_transition_time", "0.20", FCVAR_ARCHIVE);
static ConVar ui_transition_delay("ui_transition_delay", "0.3", FCVAR_ARCHIVE);

// Elapsed is seconds since the dialog opened; the default draws it finished.
static void DrawDialogTiles(int x, int y, int cols, int rows, int tabCols, int tileW, int tileT)
{
	const auto has = [&](int c, int r) { return c >= 0 && r >= 0 && c < (r ? cols : tabCols) && r < rows; };
	for (int r = 0; r < rows; r++)
		for (int c = 0; c < (r ? cols : tabCols); c++)
		{
			const bool L = has(c - 1, r), R = has(c + 1, r), U = has(c, r - 1), D = has(c, r + 1);
			const char *name = !L && !U ? "crnr_topl" : !R && !U ? "crnr_topr" : !L && !D ? "crnr_bottoml" : !R && !D ? "crnr_bottomr" : !U ? "top" : !D ? "bottom" : !L ? "left" : !R ? "right" : (r == 1 && c == tabCols - 1 && tabCols < cols) ? "interior_alt" : "interior1"; // the alt tile shades the corner under the tab's step
			char material[64];
			Q_snprintf(material, sizeof(material), "vgui/menu_tiles/ui_tile_128_%s", name);
			surface()->DrawSetColor(255, 255, 255, 255);
			surface()->DrawSetTexture(MenuTexture(material));
			surface()->DrawTexturedRect(x + c * tileW, y + r * tileT, x + (c + 1) * tileW, y + (r + 1) * tileT);
		}
	// The tiles' grid lines sit in their outermost texels, which filtering loses when a tile draws small; draw them here then.
	if (tileW >= 100)
		return;
	const int line = MAX(1, tileW / 75);
	surface()->DrawSetColor(0, 0, 0, 17);
	for (int c = 1; c < cols; c++)
		surface()->DrawFilledRect(x + c * tileW - line / 2, y + (c < tabCols ? 0 : tileT), x + c * tileW - line / 2 + line, y + rows * tileT);
	for (int r = 1; r < rows; r++)
		surface()->DrawFilledRect(x, y + r * tileT - line / 2, x + (r > 1 ? cols : tabCols) * tileW, y + r * tileT - line / 2 + line);
}

class CPortal2MenuButton : public Button
{
	DECLARE_CLASS_SIMPLE(CPortal2MenuButton, Button);
public:
	CPortal2MenuButton(Panel *parent, const char *name, const wchar_t *text, const char *style, const char *command)
		: BaseClass(parent, name, ""), m_font(INVALID_FONT), m_insetX(0), m_insetY(0), m_cursorT(0), m_valueMidX(0), m_bitmap(false)
	{
		V_wcsncpy(m_text, text, sizeof(m_text));
		m_value[0] = 0;
		Q_strncpy(m_style, style, sizeof(m_style));
		if (command)
			SetCommand(command);
		else
			SetEnabled(false);
		SetPaintBackgroundEnabled(false);
		SetPaintBorderEnabled(false);
	}

	void SetStyleFrom(IScheme *scheme)
	{
		char key[64];
		const auto str = [&](const char *field, const char *fallback) {
			Q_snprintf(key, sizeof(key), "%s.%s", m_style, field);
			const char *v = scheme->GetResourceString(key);
			if (v && *v)
				return v;
			Q_snprintf(key, sizeof(key), "HybridButton.%s", field);
			v = scheme->GetResourceString(key);
			return (v && *v) ? v : fallback;
		};
		const auto col = [&](const char *field, const char *fallback) {
			int r = 0, g = 0, b = 0, a = 255;
			sscanf(str(field, fallback), "%d %d %d %d", &r, &g, &b, &a);
			return Color(r, g, b, a);
		};
		m_textColor = col("TextColor", "0 0 0 255");
		m_focusColor = col("FocusColor", "255 255 255 255");
		m_cursorColor = col("CursorColor", "0 0 0 240");
		m_disabledColor = col("DisabledColor", "140 140 140 255");
		// The shared disabled grey is lighter than this style's normal text, so keep unavailable items below it.
		if (!Q_stricmp(m_style, "MainMenuButton"))
			m_disabledColor = Color(60, 60, 60, 255);
		// Portal 2 blends this colour in linear light, leaving 57 over the 217 panel and 69 over black; this surface blends in gamma, where those take alpha 188 and 69.
		if (m_cursorColor.a() == 240)
			m_cursorColor[3] = 188;
		else if (m_cursorColor.a() == 15)
			m_cursorColor[3] = 69;
		m_font = scheme->GetFont(str("Font", "DialogMenuItem"), true);
		// Some styles name fonts that come out tiny here; the normal dialog font reads correctly in all of them.
		if (surface()->GetFontTall(m_font) < Scale(12))
			m_font = scheme->GetFont("DialogMenuItem", true);
		m_insetX = Scale(atoi(str("TextInsetX", "10")));
		m_insetY = Scale(atoi(str("TextInsetY", "3")));
		m_cursorT = Scale(atoi(str("CursorHeight", "25")));
		if (atoi(str("AllCaps", "0")))
			V_wcsupr(m_text);
	}

	// As BaseModHybridButton sizes itself: never shorter than its font or its highlight.
	int ButtonTall() const { return MAX(surface()->GetFontTall(m_font), m_cursorT); }
	void SetBitmapStyle(IScheme *scheme)
	{
		m_bitmap = true;
		// The scheme's font for footer buttons, which Back is one of.
		const HFont bold = scheme->GetFont("ButtonText_NC", true);
		if (surface()->GetFontTall(bold) >= Scale(12))
			m_font = bold;
	}
	// newgame_chapteritem.res: the label sits at (10, 2), 20 tall, with its text centred in that height.
	void SetChapterStyle(IScheme *scheme)
	{
		const HFont font = scheme->GetFont("NewGameChapterName", true);
		if (surface()->GetFontTall(font) >= Scale(12))
			m_font = font;
		m_insetX = Scale(10);
		m_insetY = Scale(2) + (Scale(20) - surface()->GetFontTall(m_font)) / 2;
	}
	bool CursorLeftOfValue()
	{
		int x, y;
		input()->GetCursorPos(x, y);
		ScreenToLocal(x, y);
		return x < m_valueMidX;
	}
	void SetLabel(const wchar_t *text) { V_wcsncpy(m_text, text, sizeof(m_text)); }
	void SetValue(const wchar_t *v) { V_wcsncpy(m_value, v, sizeof(m_value)); }

	void Paint()
	{
		const bool enabled = IsEnabled(), focus = enabled && IsArmed();
		int w, t;
		GetSize(w, t);
		if (m_bitmap)
		{
			surface()->DrawSetColor(255, 255, 255, 255);
			surface()->DrawSetTexture(MenuTexture(IsDepressed() ? "vgui/btn_bg_click" : focus ? "vgui/btn_bg_over" : "vgui/btn_bg"));
			surface()->DrawTexturedRect(0, 0, w, t);
			int tw, tt;
			surface()->GetTextSize(m_font, m_text, tw, tt);
			surface()->DrawSetTextFont(m_font);
			surface()->DrawSetTextColor(0, 0, 0, 255);
			surface()->DrawSetTextPos((w - tw) / 2, (t - tt) / 2);
			surface()->DrawPrintText(m_text, V_wcslen(m_text));
			return;
		}
		if (focus)
		{
			surface()->DrawSetColor(m_cursorColor);
			surface()->DrawFilledRect(0, 0, w, t);
		}
		const int y = m_insetY; // BaseModHybridButton places text at the insets, without centring
		surface()->DrawSetTextFont(m_font);
		surface()->DrawSetTextColor(!enabled ? m_disabledColor : focus ? m_focusColor : m_textColor);
		surface()->DrawSetTextPos(m_insetX, y);
		surface()->DrawPrintText(m_text, V_wcslen(m_text));
		if (m_value[0])
		{
			int vw, vt;
			surface()->GetTextSize(m_font, m_value, vw, vt);
			// The game draws list arrows as Marlett glyphs, a font the install doesn't ship, so these are triangles of the same size.
			const int arrow = Scale(6), gap = Scale(6), right = w - m_insetX - arrow, valueX = right - gap - vw, left = valueX - gap - arrow;
			const int mid = y + vt / 2;
			surface()->DrawSetColor(!enabled ? m_disabledColor : focus ? m_focusColor : m_textColor);
			for (int i = 0; i < arrow; i++)
			{
				const int half = MAX(1, (i + 1) * 3 / 4); // tips point outward
				surface()->DrawFilledRect(left + i, mid - half, left + i + 1, mid + half);
				surface()->DrawFilledRect(right + arrow - i - 1, mid - half, right + arrow - i, mid + half);
			}
			m_valueMidX = valueX + vw / 2;
			surface()->DrawSetTextPos(valueX, y);
			surface()->DrawPrintText(m_value, V_wcslen(m_value));
		}
	}

private:
	wchar_t m_text[128], m_value[64];
	char m_style[64];
	HFont m_font;
	int m_insetX, m_insetY, m_cursorT, m_valueMidX;
	bool m_bitmap;
	Color m_textColor, m_focusColor, m_cursorColor, m_disabledColor;
};

class CPortal2Slider : public Panel
{
	DECLARE_CLASS_SIMPLE(CPortal2Slider, Panel);
public:
	CPortal2Slider(Panel *parent, const char *name, const wchar_t *text, ConVar *var, float lo, float hi, float step, HFont font)
		: BaseClass(parent, name), m_var(var), m_lo(lo), m_hi(hi), m_step(step), m_font(font)
	{
		V_wcsncpy(m_text, text, sizeof(m_text));
		SetPaintBackgroundEnabled(false);
	}
	void Paint()
	{
		int w, t;
		GetSize(w, t);
		surface()->DrawSetTextFont(m_font);
		surface()->DrawSetTextColor(m_var ? Color(0, 0, 0, 255) : Color(140, 140, 140, 255));
		surface()->DrawSetTextPos(Scale(10), (t - surface()->GetFontTall(m_font)) / 2);
		surface()->DrawPrintText(m_text, V_wcslen(m_text));
		const int x0 = w / 2, x1 = w - Scale(10), y = t / 2, h = Scale(3);
		surface()->DrawSetColor(120, 120, 120, 255);
		surface()->DrawFilledRect(x0, y - h / 2, x1, y - h / 2 + h);
		if (!m_var)
			return;
		float f = clamp((m_var->GetFloat() - m_lo) / (m_hi - m_lo), 0.0f, 1.0f);
		if (m_inverse)
			f = 1.0f - f;
		const int knob = x0 + (int)(f * (x1 - x0));
		surface()->DrawSetColor(0, 0, 0, 255);
		surface()->DrawFilledRect(x0, y - h / 2, knob, y - h / 2 + h);
		surface()->DrawFilledRect(knob - h, y - h * 2, knob + h, y + h * 2);
	}
	// inverseFill in the layout file: the low end of the range sits on the right
	void SetInverse(bool inverse) { m_inverse = inverse; }
	void OnMousePressed(MouseCode) { SetFromCursor(); }
	void OnCursorMoved(int, int)
	{
		if (input()->IsMouseDown(MOUSE_LEFT))
			SetFromCursor();
	}
private:
	void SetFromCursor()
	{
		if (!m_var)
			return;
		int x, y, w, t;
		input()->GetCursorPos(x, y);
		ScreenToLocal(x, y);
		GetSize(w, t);
		const int x0 = w / 2, x1 = w - Scale(10);
		float f = clamp((x - x0) / (float)MAX(1, x1 - x0), 0.0f, 1.0f);
		if (m_inverse)
			f = 1.0f - f;
		float v = m_lo + f * (m_hi - m_lo);
		if (m_step > 0)
			v = m_lo + floor((v - m_lo) / m_step + 0.5f) * m_step;
		m_var->SetValue(v);
	}
	wchar_t m_text[128];
	ConVar *m_var;
	float m_lo, m_hi, m_step;
	HFont m_font;
	bool m_inverse = false;
};

// What the "message" dialog says
static wchar_t s_messageText[512];

class CPortal2Dialog : public Panel
{
	DECLARE_CLASS_SIMPLE(CPortal2Dialog, Panel);
public:
	CPortal2Dialog(Panel *menu, const char *name)
		: BaseClass(menu, name), m_menu(menu), m_image(-1), m_imgX(0), m_imgY(0), m_imgW(0), m_imgT(0), m_listX(0), m_listY(0), m_listW(0), m_listT(0), m_rowT(0), m_barW(0), m_scroll(0), m_tileW(0), m_tileT(0), m_tilesW(1), m_tilesT(1), m_tabCols(1), m_panelT(0)
	{
		SetPaintBackgroundEnabled(false);
		SetScheme(menu->GetScheme());
		Q_strncpy(m_kind, name, sizeof(m_kind));
		m_title[0] = 0;
		m_subtitle[0] = 0;
		m_subX = m_subY = 0;
		m_titleFont = vgui::scheme()->GetIScheme(menu->GetScheme())->GetFont("DialogTitle", true);
		m_smallFont = vgui::scheme()->GetIScheme(menu->GetScheme())->GetFont("DialogMenuItem", true);
	}

	void Load(int screenTall)
	{
		IScheme *scheme = vgui::scheme()->GetIScheme(GetScheme());
		const bool saveLoad = !Q_stricmp(m_kind, "save") || !Q_stricmp(m_kind, "load");
		char path[MAX_PATH];
		Q_snprintf(path, sizeof(path), "resource/ui/basemodui/%s.res", saveLoad ? "saveloadgamedialog" : m_kind);
		KeyValues *res = new KeyValues("res");
		int tilesW = 5, tilesT = 4;
		// GenericConfirmation's layout file has no size or rows: the client sizes it to its text. These stay on the dialog grid.
		const bool confirm = !Q_stricmp(m_kind, "confirmexit") || !Q_stricmp(m_kind, "confirmload");
		const bool message = !Q_stricmp(m_kind, "message");
		if (confirm || message)
			tilesT = 2;
		else if (res->LoadFromFile(g_pFullFileSystem, path, "GAME"))
		{
			if (KeyValues *frame = res->GetFirstTrueSubKey())
			{
				tilesW = frame->GetInt("wide", tilesW);
				tilesT = frame->GetInt("tall", tilesT);
			}
		}
		const int w = Scale(tilesW * atoi(scheme->GetResourceString("Dialog.TileWidth")));
		m_tileW = Scale(atoi(scheme->GetResourceString("Dialog.TileWidth")));
		m_tileT = Scale(atoi(scheme->GetResourceString("Dialog.TileHeight")));
		m_tilesW = tilesW;
		m_tilesT = tilesT + 1;
		// The title sits in a tab one tile high, above the rows the layout file counts; the back button hangs below the panel.
		const int backW = Scale(52), backT = Scale(15), backGap = Scale(12);
		const int top = m_tileT;
		m_panelT = m_tileT * m_tilesT;
		const int t = m_panelT + backGap + backT;
		const int x = Scale(atoi(scheme->GetResourceString("Dialog.PinFromLeft")));
		const int y = MAX(0, screenTall - Scale(atoi(scheme->GetResourceString("Dialog.PinFromBottom"))) - t);
		SetBounds(x, y, w, t);

		for (KeyValues *kv = res->GetFirstTrueSubKey(); kv != NULL; kv = kv->GetNextTrueSubKey())
		{
			const char *control = kv->GetString("ControlName");
			const int cx = Scale(kv->GetInt("xpos")), cy = Scale(kv->GetInt("ypos")) + top;
			const int cw = kv->GetInt("wide") ? Scale(kv->GetInt("wide")) : w;
			const int ct = Scale(kv->GetInt("tall", 20));
			if (!Q_stricmp(control, "BaseModHybridButton"))
			{
				if (kv->GetInt("visible", 1))
					AddButton(kv, cx, cy, cw, ct, scheme);
			}
			else if (!Q_stricmp(control, "SliderControl"))
			{
				if (!kv->GetInt("visible", 1))
					continue;
				wchar_t text[128];
				const char *token = kv->GetName();
				for (int i = 0; i < ARRAYSIZE(s_sliderLabels); i++)
					if (!Q_stricmp(kv->GetName(), s_sliderLabels[i].slider))
						token = s_sliderLabels[i].token;
				Localized(token, text, sizeof(text));
				CPortal2Slider *s = new CPortal2Slider(this, kv->GetName(), text, cvar->FindVar(kv->GetString("conCommand")), kv->GetFloat("minValue"), kv->GetFloat("maxValue", 1), kv->GetFloat("stepSize"), scheme->GetFont("DialogMenuItem", true));
				s->SetInverse(kv->GetInt("inverseFill") != 0);
				s->SetBounds(cx, cy, cw, ct);
			}
			else if (!Q_stricmp(control, "GenericPanelList") || !Q_stricmp(control, "SectionedListPanel"))
			{
				m_listX = cx; m_listY = cy; m_listW = cw; m_listT = ct - (m_listY - cy);
			}
			else if (!Q_stricmp(control, "ImagePanel") && (!Q_stricmp(kv->GetName(), "ChapterImage")))
			{
				m_imgX = cx; m_imgY = cy; m_imgW = cw; m_imgT = ct;
			}
			else if (!Q_stricmp(kv->GetName(), "ChapterText"))
			{
				m_subX = cx; m_subY = cy;
			}
		}
		res->deleteThis();

		m_rowT = Scale(20);
		const bool chapters = !Q_stricmp(m_kind, "newgamedialog");
		// Lists run down to the back button, so every row fits without scrolling. New Game keeps the size in its layout file and scrolls, as the game does.
		if (m_listT > 0 && !chapters)
			m_listT = m_panelT - m_listY;
		if (chapters)
		{
			m_rowT = Scale(25); // newgame_chapteritem.res
			m_barW = Scale(atoi(scheme->GetResourceString("ScrollBar.Wide")));
			if (!m_barW)
				m_barW = Scale(12);
			FillChapters(scheme);
			for (int i = 0; i < m_rows.Count(); i++)
				m_rows[i]->SetChapterStyle(scheme);
		}
		else if (!Q_stricmp(m_kind, "keybindings"))
			FillBindings(scheme);
		else if (saveLoad)
			FillSaves(scheme);
		LayoutRows();

		wchar_t back[32];
		Localized(confirm ? "#L4D360UI_Cancel" : message ? "#L4D360UI_Ok" : "#L4D360UI_Back", back, sizeof(back));
		if (back[0] == '#')
			V_wcsncpy(back, confirm ? L"CANCEL" : L"BACK", sizeof(back));
		if (confirm)
		{
			wchar_t ok[32];
			Localized("#L4D360UI_Ok", ok, sizeof(ok));
			CPortal2MenuButton *yes = new CPortal2MenuButton(this, "BtnOk", ok, "DefaultButton", !Q_stricmp(m_kind, "confirmexit") ? "confirmed:Disconnect" : "confirmed:latest");
			yes->AddActionSignalTarget(m_menu);
			yes->SetStyleFrom(scheme);
			yes->SetBitmapStyle(scheme);
			yes->SetBounds(backW + Scale(6), t - backT, backW, backT);
			Localized(!Q_stricmp(m_kind, "confirmexit") ? "#L4D360UI_LeaveMultiplayerConfMsg" : "#Portal2UI_LoadLastSaveConfMsg", m_body, sizeof(m_body));
		}
		else if (message)
			V_wcsncpy(m_body, s_messageText, sizeof(m_body));
		CPortal2MenuButton *b = new CPortal2MenuButton(this, "BtnBack", back, "DefaultButton", "back");
		b->AddActionSignalTarget(m_menu);
		b->SetStyleFrom(scheme);
		b->SetBitmapStyle(scheme);
		b->SetBounds(0, t - backT, backW, backT);

		const struct { const char *kind, *token; } titles[] = {
			{ "confirmexit", "#L4D360UI_LeaveMultiplayerConf" }, { "confirmload", "#PORTAL2_InGameMainMenu_LoadLastSave" },
			{ "singleplayer", "#PORTAL2_PlaySinglePlayer_Header" }, { "options", "#PORTAL2_MainMenu_Options" }, { "audio", "#GameUI_Audio" }, { "video", "#GameUI_Video" },
			{ "keyboardmouse", "#L4D360UI_KeyboardMouse" }, { "advancedvideo", "#PORTAL2_AdvancedVideo" }, { "newgamedialog", "#PORTAL2_NewGame" }, { "save", "#PORTAL2_SaveGame" }, { "load", "#PORTAL2_LoadGame" },
		};
		for (int i = 0; i < ARRAYSIZE(titles); i++)
			if (!Q_stricmp(m_kind, titles[i].kind))
			{
				Localized(titles[i].token, m_title, sizeof(m_title));
				V_wcsupr(m_title);
			}
		int titleW, titleT;
		if (message)
			V_wcsncpy(m_title, L"ERROR", sizeof(m_title));
		surface()->GetTextSize(m_titleFont, m_title, titleW, titleT);
		m_tabCols = m_tileW ? clamp((titleW + 2 * Scale(11) + m_tileW - 1) / m_tileW, 1, m_tilesW) : m_tilesW;
	}

	void Paint()
	{
		int w, t;
		GetSize(w, t);
		DrawDialogTiles(0, 0, m_tilesW, m_tilesT, m_tabCols, m_tileW, m_tileT);
		if (m_body[0])
			PaintBody(w);
		if (m_title[0])
		{
			int tw, tt;
			surface()->GetTextSize(m_titleFont, m_title, tw, tt);
			surface()->DrawSetTextFont(tw + Scale(20) > w ? m_smallFont : m_titleFont);
			surface()->DrawSetTextColor(0, 0, 0, 255);
			surface()->DrawSetTextPos(Scale(10), (m_tileT - tt) / 2 + Scale(1));
			surface()->DrawPrintText(m_title, V_wcslen(m_title));
		}
		if (m_image != -1)
		{
			surface()->DrawSetColor(0, 0, 0, 255);
			surface()->DrawFilledRect(m_imgX, m_imgY, m_imgX + m_imgW, m_imgY + m_imgT);
			surface()->DrawSetColor(255, 255, 255, 255);
			surface()->DrawSetTexture(m_image);
			surface()->DrawTexturedRect(m_imgX, m_imgY, m_imgX + m_imgW, m_imgY + m_imgT);
			surface()->DrawSetTextFont(m_smallFont);
			surface()->DrawSetTextColor(0, 0, 0, 255);
			surface()->DrawSetTextPos(m_subX, m_subY);
			surface()->DrawPrintText(m_subtitle, V_wcslen(m_subtitle));
		}
		const int visibleRows = m_rowT ? m_listT / m_rowT : 0;
		if (m_barW && m_rows.Count() > visibleRows)
		{
			// Colours from the scheme's ScrollBarSlider entries.
			const int x = m_listX + m_listW - m_barW;
			surface()->DrawSetColor(0, 0, 0, 40);
			surface()->DrawFilledRect(x, m_listY, x + m_barW, m_listY + m_listT);
			surface()->DrawSetColor(0, 0, 0, 255);
			surface()->DrawFilledRect(x, m_listY + m_listT * m_scroll / m_rows.Count(), x + m_barW, m_listY + m_listT * (m_scroll + visibleRows) / m_rows.Count());
		}
	}

	void OnMouseWheeled(int delta)
	{
		const int visible = m_rowT ? m_listT / m_rowT : 0;
		m_scroll = clamp(m_scroll - delta, 0, MAX(0, m_rows.Count() - visible));
		LayoutRows();
	}
	void OnMousePressed(MouseCode code)
	{
		// Clicking the scroll bar pages towards the click.
		int x, y;
		input()->GetCursorPos(x, y);
		ScreenToLocal(x, y);
		const int visible = m_rowT ? m_listT / m_rowT : 0;
		if (m_barW && x >= m_listX + m_listW - m_barW && x < m_listX + m_listW && y >= m_listY && y < m_listY + m_listT)
			OnMouseWheeled(y < m_listY + m_listT / 2 ? visible : -visible);
		else
			BaseClass::OnMousePressed(code);
	}

	void SelectChapter(int n)
	{
		char mat[64];
		Q_snprintf(mat, sizeof(mat), "vgui/chapters/chapter%d", n);
		if (m_image == -1)
			m_image = surface()->CreateNewTextureID();
		surface()->DrawSetTextureFile(m_image, mat, false, false);
		char token[64];
		Q_snprintf(token, sizeof(token), "#portal2_Chapter%d_Subtitle", n);
		Localized(token, m_subtitle, sizeof(m_subtitle));
	}

	bool CycleBack(const char *button)
	{
		for (int i = 0; i < m_cycle.Count(); i++)
			if (!Q_stricmp(m_cycle[i].option->button, button))
				return m_cycle[i].button->CursorLeftOfValue();
		return false;
	}
	CPortal2MenuButton *Row(int i) { return m_rows.IsValidIndex(i) ? m_rows[i] : NULL; }
	const char *BindingOf(int i) { return m_bindings.IsValidIndex(i) ? m_bindings[i].String() : NULL; }
	void RefreshBindings()
	{
		for (int i = 0; i < m_rows.Count(); i++)
			if (m_bindings[i].Length())
				ShowKey(i);
	}
	void RefreshLists()
	{
		for (int i = 0; i < m_cycle.Count(); i++)
			m_cycle[i].button->SetValue(ListValue(m_cycle[i].option));
	}

private:
	static const wchar_t *ListValue(const ListOption_t *o)
	{
		ConVar *v = cvar->FindVar(o->cvar);
		if (!Q_stricmp(o->cvar, "closecaption"))
		{
			// The game's three captioning choices, from dropdowncaption.res.
			ConVar *sub = cvar->FindVar("cc_subtitles");
			static wchar_t caption[64];
			Localized(!v || !v->GetBool() ? "#L4D360UI_AudioOptions_CaptionOff" : sub && sub->GetBool() ? "#L4D360UI_AudioOptions_CaptionSubtitles" : "#L4D360UI_AudioOptions_CaptionOn", caption, sizeof(caption));
			return caption;
		}
		return v && !Q_stricmp(v->GetString(), o->values[1]) ? L"ON" : L"OFF";
	}
	void AddButton(KeyValues *kv, int x, int y, int w, int t, IScheme *scheme)
	{
		wchar_t text[128];
		const char *label = kv->GetString("labelText");
		if (label[0] == '#' && !g_pVGuiLocalize->Find(label))
			return; // items from later updates whose strings this install lacks
		Localized(label, text, sizeof(text));
		const char *style = kv->GetString("style", "DefaultButton");
		const char *command = MapCommandIfUsable(kv->GetString("command"));
		const ListOption_t *option = NULL;
		for (int i = 0; i < ARRAYSIZE(s_listOptions); i++)
			if (!Q_stricmp(kv->GetName(), s_listOptions[i].button) && cvar->FindVar(s_listOptions[i].cvar))
				option = &s_listOptions[i];
		char cycle[64];
		if (option)
		{
			Q_snprintf(cycle, sizeof(cycle), "cycle:%s", option->button);
			command = cycle;
		}
		if (!Q_stricmp(kv->GetName(), "BtnEditBindings"))
			command = "dlg:keybindings";
		CPortal2MenuButton *b = new CPortal2MenuButton(this, kv->GetName(), text, style, command);
		b->AddActionSignalTarget(m_menu);
		b->SetStyleFrom(scheme);
		b->SetBounds(x, y, w, MAX(t, b->ButtonTall()));
		if (option)
		{
			CycleRow_t row = { b, option };
			m_cycle.AddToTail(row);
			b->SetValue(ListValue(option));
		}
	}
	CPortal2MenuButton *AddRow(const wchar_t *text, const char *command, const char *binding, IScheme *scheme)
	{
		CPortal2MenuButton *b = new CPortal2MenuButton(this, "row", text, "DefaultButton", command);
		b->AddActionSignalTarget(m_menu);
		b->SetStyleFrom(scheme);
		m_rows.AddToTail(b);
		m_bindings.AddToTail(CUtlString(binding ? binding : ""));
		return b;
	}
	void FillChapters(IScheme *scheme)
	{
		for (int n = 1; n <= ARRAYSIZE(k_ChapterMaps); n++)
		{
			char token[64], cmd[32];
			wchar_t text[128];
			Q_snprintf(token, sizeof(token), "#portal2_Chapter%d_Title", n);
			Q_snprintf(cmd, sizeof(cmd), "chapter:%d", n);
			Localized(token, text, sizeof(text));
			AddRow(text, cmd, NULL, scheme);
		}
		SelectChapter(1);
	}
	void FillSaves(IScheme *scheme)
	{
		const bool save = !Q_stricmp(m_kind, "save");
		if (save)
			AddRow(L"NEW SAVE", "save:", NULL, scheme);
		FileFindHandle_t h;
		for (const char *f = g_pFullFileSystem->FindFirstEx("save/*.sav", "MOD", &h); f; f = g_pFullFileSystem->FindNext(h))
		{
			char name[MAX_PATH], cmd[MAX_PATH + 8];
			wchar_t text[128];
			V_FileBase(f, name, sizeof(name));
			Q_snprintf(cmd, sizeof(cmd), "%s:%s", save ? "save" : "load", name);
			g_pVGuiLocalize->ConvertANSIToUnicode(name, text, sizeof(text));
			AddRow(text, cmd, NULL, scheme);
		}
		g_pFullFileSystem->FindClose(h);
		if (!m_rows.Count())
			AddRow(L"NO SAVES", NULL, NULL, scheme);
	}
	void FillBindings(IScheme *scheme)
	{
		m_listX = 0; m_listW = GetWide(); m_listY = m_tileT + Scale(10); m_listT = m_panelT - m_listY - Scale(10);
		CUtlBuffer buf(0, 0, CUtlBuffer::TEXT_BUFFER);
		if (!g_pFullFileSystem->ReadFile("scripts/kb_act.lst", "GAME", buf))
			return;
		buf.PutChar(0);
		char tok[2][128];
		const char *p = (const char *)buf.Base();
		for (;;)
		{
			for (int have = 0; have < 2; have++)
			{
				p = strchr(p, '"');
				if (!p)
					return;
				const char *e = strchr(p + 1, '"');
				if (!e)
					return;
				V_strncpy(tok[have], p + 1, MIN((int)sizeof(tok[have]), (int)(e - p)));
				p = e + 1;
			}
			if (tok[1][0] == '=')
				continue;
			wchar_t text[128];
			Localized(tok[1], text, sizeof(text));
			const bool section = !Q_stricmp(tok[0], "blank");
			char cmd[32];
			Q_snprintf(cmd, sizeof(cmd), "bind:%d", m_rows.Count());
			AddRow(text, section ? NULL : cmd, section ? NULL : tok[0], scheme);
			if (!section)
				ShowKey(m_rows.Count() - 1);
		}
	}
	void ShowKey(int i)
	{
		const char *key = engine->Key_LookupBinding(m_bindings[i].String());
		wchar_t text[64];
		g_pVGuiLocalize->ConvertANSIToUnicode(key ? key : "", text, sizeof(text));
		V_wcsupr(text);
		m_rows[i]->SetValue(text);
	}
	void LayoutRows()
	{
		for (int i = 0; i < m_rows.Count(); i++)
		{
			const int y = m_listY + (i - m_scroll) * m_rowT;
			const bool show = i >= m_scroll && y + m_rowT <= m_listY + m_listT;
			m_rows[i]->SetVisible(show);
			m_rows[i]->SetBounds(m_listX, y, m_listW - m_barW, m_rowT);
		}
	}

	struct CycleRow_t { CPortal2MenuButton *button; const ListOption_t *option; };
	Panel *m_menu;
	// Word wrapped, breaking at the strings' own line ends too
	void PaintBody(int w)
	{
		const int x = Scale(10), maxW = w - Scale(20), lineT = surface()->GetFontTall(m_smallFont);
		int y = m_tileT + Scale(8);
		surface()->DrawSetTextFont(m_smallFont);
		surface()->DrawSetTextColor(0, 0, 0, 255);
		const wchar_t *p = m_body;
		while (*p)
		{
			int len = 0, fit = 0, lineW = 0;
			for (; p[len] && p[len] != L'\n'; len++)
			{
				lineW += surface()->GetCharacterWidth(m_smallFont, p[len]);
				if (lineW > maxW)
					break;
				if (p[len] == L' ')
					fit = len;
			}
			const int count = (p[len] && p[len] != L'\n' && fit) ? fit : len;
			surface()->DrawSetTextPos(x, y);
			surface()->DrawPrintText(p, count);
			y += lineT;
			p += count;
			if (*p == L' ' || *p == L'\n')
				p++;
		}
	}
	char m_kind[32];
	wchar_t m_body[512] = L"";
	wchar_t m_title[64];
	HFont m_titleFont, m_smallFont;
	wchar_t m_subtitle[128];
	int m_subX, m_subY;
	int m_image, m_imgX, m_imgY, m_imgW, m_imgT;
	int m_listX, m_listY, m_listW, m_listT, m_rowT, m_scroll, m_barW;
	int m_tileW, m_tileT, m_tilesW, m_tilesT, m_tabCols, m_panelT;
	CUtlVector<CPortal2MenuButton *> m_rows;
	CUtlVector<CUtlString> m_bindings;
	CUtlVector<CycleRow_t> m_cycle;
};

// BaseModUI::LoadingProgress, read from client.so: the chapter's picture over the whole screen, and a row of dots at the bottom right.
// Chapter by map from the client's table at 0x18b2580; unlisted maps use the first picture, as it does.
static const struct { const char *map; int chapter; } k_LoadingChapters[] = {
	{ "sp_a1_intro1", 1 }, { "sp_a1_intro2", 1 }, { "sp_a1_intro3", 1 }, { "sp_a1_intro4", 1 }, { "sp_a1_intro5", 1 }, { "sp_a1_intro6", 1 }, { "sp_a1_intro7", 1 }, { "sp_a1_wakeup", 1 },
	{ "sp_a2_intro", 1 }, { "sp_a2_laser_intro", 1 }, { "sp_a2_laser_stairs", 1 }, { "sp_a2_dual_lasers", 1 }, { "sp_a2_laser_over_goo", 1 }, { "sp_a2_catapult_intro", 1 },
	{ "sp_a2_trust_fling", 2 }, { "sp_a2_pit_flings", 2 }, { "sp_a2_fizzler_intro", 2 }, { "sp_a2_sphere_peek", 2 }, { "sp_a2_ricochet", 2 }, { "sp_a2_bridge_intro", 2 }, { "sp_a2_bridge_the_gap", 2 },
	{ "sp_a2_turret_intro", 2 }, { "sp_a2_laser_relays", 2 }, { "sp_a2_turret_blocker", 2 }, { "sp_a2_laser_vs_turret", 2 }, { "sp_a2_pull_the_rug", 2 }, { "sp_a2_column_blocker", 2 }, { "sp_a2_laser_chaining", 2 },
	{ "sp_a2_triple_laser", 2 }, { "sp_a2_bts1", 2 }, { "sp_a2_bts2", 2 }, { "sp_a2_bts3", 2 }, { "sp_a2_bts4", 2 }, { "sp_a2_bts5", 2 }, { "sp_a2_bts6", 2 }, { "sp_a2_core", 2 },
	{ "sp_a3_00", 3 }, { "sp_a3_01", 3 }, { "sp_a3_03", 3 }, { "sp_a3_jump_intro", 3 }, { "sp_a3_bomb_flings", 3 }, { "sp_a3_crazy_box", 3 }, { "sp_a3_transition01", 3 }, { "sp_a3_speed_ramp", 3 },
	{ "sp_a3_speed_flings", 4 }, { "sp_a3_portal_intro", 4 }, { "sp_a3_end", 4 },
	{ "sp_a4_intro", 5 }, { "sp_a4_tb_intro", 5 }, { "sp_a4_tb_trust_drop", 5 }, { "sp_a4_tb_wall_button", 5 }, { "sp_a4_tb_polarity", 5 }, { "sp_a4_tb_catch", 5 }, { "sp_a4_stop_the_box", 5 },
	{ "sp_a4_laser_catapult", 5 }, { "sp_a4_laser_platform", 5 }, { "sp_a4_speed_tb_catch", 5 }, { "sp_a4_jump_polarity", 5 }, { "sp_a4_finale1", 5 }, { "sp_a4_finale2", 5 },
};
static char s_loadingMap[64];

class CPortal2LoadingScreen : public Panel
{
	DECLARE_CLASS_SIMPLE(CPortal2LoadingScreen, Panel);
public:
	explicit CPortal2LoadingScreen(Panel *parent) : BaseClass(parent, "Portal2LoadingScreen"), m_fraction(0.0f), m_lit(-1)
	{
		SetPaintBackgroundEnabled(false);
		SetMouseInputEnabled(false);
		SetKeyBoardInputEnabled(false);
		SetZPos(10000);
		// As the fork's loading dialog is: vgui paints popups even while the panel tree under the menu is hidden
		MakePopup(false, false);
	}
	bool SetFraction(float fraction)
	{
		m_fraction = clamp(fraction, 0.0f, 1.0f);
		const int lit = (int)(k_NumDots * m_fraction);
		if (lit == m_lit)
			return false;
		m_lit = lit;
		return true;
	}
	void Paint()
	{
		EM_ASM({ if (Module.p2loadingPaint) Module.p2loadingPaint(); });
		int w, t;
		surface()->GetScreenSize(w, t);
		SetBounds(0, 0, w, t);
		MoveToFront();
		surface()->DrawSetColor(0, 0, 0, 255);
		surface()->DrawFilledRect(0, 0, w, t);
		PaintPicture(w, t);
		PaintDots(w, t);
	}
private:
	enum { k_NumDots = 15 };
	void PaintPicture(int w, int t)
	{
		int chapter = 0;
		for (int i = 0; i < ARRAYSIZE(k_LoadingChapters); i++)
			if (!Q_stricmp(k_LoadingChapters[i].map, s_loadingMap))
				chapter = k_LoadingChapters[i].chapter;
		char material[128];
		Q_snprintf(material, sizeof(material), "vgui/loading_screens/loadingscreen_default_%c_1%s", 'a' + MAX(chapter - 1, 0), w * 10 > t * 15 ? "_widescreen" : "");
		surface()->DrawSetColor(255, 255, 255, 255);
		surface()->DrawSetTexture(MenuTexture(material));
		surface()->DrawTexturedRect(0, 0, w, t);
	}
	// loadbar_dots holds four cells: unlit, lit, then the last lit dot
	void PaintDots(int w, int t)
	{
		const int dotW = Scale(8), dotT = Scale(8), gap = Scale(3);
		const int y = t - Scale(11) - dotT;
		int x = w - Scale(11) - k_NumDots * dotW - (k_NumDots - 1) * gap;
		surface()->DrawSetTexture(MenuTexture("vgui/loadbar_dots"));
		const int lit = (int)(k_NumDots * m_fraction);
		for (int i = 0; i < k_NumDots; i++, x += dotW + gap)
		{
			surface()->DrawSetColor(255, 255, 255, 80);
			surface()->DrawTexturedSubRect(x, y, x + dotW, y + dotT, 0.0f, 0.0f, 0.25f, 1.0f);
			if (i < lit)
			{
				surface()->DrawSetColor(255, 255, 255, 255);
				const float u = i == lit - 1 && lit == k_NumDots ? 0.5f : 0.25f;
				surface()->DrawTexturedSubRect(x, y, x + dotW, y + dotT, u, 0.0f, u + 0.25f, 1.0f);
			}
		}
	}
	float m_fraction;
	int m_lit;
};
static CPortal2LoadingScreen *s_loadingScreen;

void Portal2Loading_Start(Panel *parent)
{
	if (!s_loadingScreen)
		s_loadingScreen = new CPortal2LoadingScreen(parent);
	// A panel with no size never paints
	int w, t;
	surface()->GetScreenSize(w, t);
	s_loadingScreen->SetBounds(0, 0, w, t);
	s_loadingScreen->SetFraction(0.0f);
	s_loadingScreen->SetVisible(true);
}
bool Portal2Loading_SetProgress(float fraction)
{
	if (!s_loadingScreen)
		return false;
	// Saves and level changes only name their map once the load is under way
	char level[64];
	const char *name = engine->GetLevelName();
	if (name && name[0])
	{
		V_FileBase(name, level, sizeof(level));
		Portal2Loading_SetMap(level);
	}
	return s_loadingScreen->SetFraction(fraction);
}
void Portal2Loading_Stop()
{
	if (s_loadingScreen)
		s_loadingScreen->SetVisible(false);
}
void Portal2Loading_SetMap(const char *mapName) { Q_strncpy(s_loadingMap, mapName, sizeof(s_loadingMap)); }

static CPortal2Menu *s_portal2Menu;

bool Portal2Menu_Wanted()
{
	static int s_wanted = -1;
	if (s_wanted < 0)
		s_wanted = g_pFullFileSystem->FileExists(k_MainMenuRes, "GAME") ? 1 : 0;
	return s_wanted == 1;
}

CPortal2Menu::CPortal2Menu(Panel *parent) : BaseClass(parent, "Portal2Menu"), m_transitionState(0), m_autosaveAt(0.0), m_uploadCheckAt(0.0), m_inLevel(false), m_built(false), m_logo(-1), m_dialogX(0), m_dialogY(0), m_dialogW(0), m_dialogT(0), m_trapRow(-1)
{
	s_portal2Menu = this;
	g_pVGuiLocalize->AddFile("resource/basemodui_%language%.txt", "GAME", true);
	g_pVGuiLocalize->AddFile("resource/basemodui_tu_%language%.txt", "GAME", true);
	g_pVGuiLocalize->AddFile("resource/portal2_%language%.txt", "GAME", true);
	HScheme hScheme = vgui::scheme()->LoadSchemeFromFile(k_SchemeRes, "basemodui_scheme");
	if (hScheme)
		SetScheme(hScheme);
	SetPaintBackgroundEnabled(false);
	SetProportional(true);
	// GameUI's root panel has mouse input off, so only popups get clicks; the fork's menu is one for the same reason.
	MakePopup(false, false);
	SetMouseInputEnabled(true);
	SetKeyBoardInputEnabled(false);
	ivgui()->AddTickSignal(GetVPanel(), 100);
}

void CPortal2Menu::Build(bool inLevel)
{
	CloseAllDialogs();
	for (int i = 0; i < m_buttons.Count(); i++)
		m_buttons[i]->MarkForDeletion();
	m_buttons.RemoveAll();
	// Load Last Save only shows in a level, and has to have something to load. Saving isn't allowed until the client is active.
	if (inLevel && !m_inLevel)
		m_autosaveAt = Plat_FloatTime() + 2.0;
	m_inLevel = inLevel;
	m_built = true;

	KeyValues *res = new KeyValues("res");
	if (!res->LoadFromFile(g_pFullFileSystem, inLevel ? k_PauseMenuRes : k_MainMenuRes, "GAME"))
	{
		Warning("Portal2Menu: no layout file\n");
		res->deleteThis();
		return;
	}
	IScheme *scheme = vgui::scheme()->GetIScheme(GetScheme());

	int wide, tall;
	surface()->GetScreenSize(wide, tall);
	SetBounds(0, 0, wide, tall);

	int originX = 0, originY = 0, dialogW = 0;
	if (inLevel)
	{
		// The pause menu's frame is sized in dialog tiles and pinned to the bottom left.
		KeyValues *frame = res->FindKey("InGameMainMenu");
		const int tileW = atoi(scheme->GetResourceString("Dialog.TileWidth")), tileH = atoi(scheme->GetResourceString("Dialog.TileHeight"));
		dialogW = Scale((frame ? frame->GetInt("wide", 5) : 5) * tileW);
		const int dialogT = Scale((frame ? frame->GetInt("tall", 4) : 4) * tileH);
		originX = Scale(atoi(scheme->GetResourceString("Dialog.PinFromLeft")));
		originY = tall - Scale(atoi(scheme->GetResourceString("Dialog.PinFromBottom"))) - dialogT;
		m_dialogX = originX; m_dialogY = originY; m_dialogW = dialogW; m_dialogT = dialogT;
	}

	for (KeyValues *kv = res->GetFirstTrueSubKey(); kv != NULL; kv = kv->GetNextTrueSubKey())
	{
		if (Q_stricmp(kv->GetString("ControlName"), "BaseModHybridButton") || !kv->GetInt("visible", 1))
			continue;
		const char *style = kv->GetString("style", "DefaultButton");
		if (!Q_stricmp(style, "BitmapButton"))
			continue;

		wchar_t text[128];
		const char *label = kv->GetString("labelText");
		const wchar_t *found = g_pVGuiLocalize->Find(label);
		if (!found || !Q_stricmp(kv->GetString("command"), "PlaytestDemos"))
			continue; // strings for later DLC items may be absent, and playtests need the workshop
		V_wcsncpy(text, found, sizeof(text));

		CPortal2MenuButton *b = new CPortal2MenuButton(this, kv->GetName(), text, style, MapCommandIfUsable(kv->GetString("command")));
		b->AddActionSignalTarget(this);
		b->SetStyleFrom(scheme);
		const int x = originX + Scale(kv->GetInt("xpos")), y = originY + Scale(kv->GetInt("ypos"));
		const int w = kv->GetInt("wide") ? Scale(kv->GetInt("wide")) : dialogW, t = Scale(kv->GetInt("tall", 20));
		b->SetBounds(x, y, w, MAX(t, b->ButtonTall()));
		m_buttons.AddToTail(b);
	}
	res->deleteThis();

	if (!inLevel && m_buttons.Count())
	{
		// This port's own rows, on the layout's 30 unit step below its last one. Set after styling so the text keeps its case.
		static const struct { const wchar_t *text; const char *command; } s_extra[] = {
			{ L"port by @._.dasher._. (dc)", "nothing" },
			{ L"wasm.rip", "openwasmrip" },
		};
		int x, y, w, t;
		m_buttons.Tail()->GetBounds(x, y, w, t);
		for (int i = 0; i < ARRAYSIZE(s_extra); i++)
		{
			CPortal2MenuButton *b = new CPortal2MenuButton(this, "BtnPort", s_extra[i].text, "MainMenuButton", s_extra[i].command);
			b->AddActionSignalTarget(this);
			b->SetStyleFrom(scheme);
			b->SetLabel(s_extra[i].text);
			b->SetBounds(x, y + Scale(30) * (i + 1), w, t);
			m_buttons.AddToTail(b);
		}
	}
}

void CPortal2Menu::ShowRoot(bool show)
{
	for (int i = 0; i < m_buttons.Count(); i++)
		m_buttons[i]->SetVisible(show);
}

void CPortal2Menu::OpenDialog(const char *name)
{
	int wide, tall;
	surface()->GetScreenSize(wide, tall);
	if (m_dialogs.Count())
		m_dialogs.Tail()->SetVisible(false);
	ShowRoot(false);
	CPortal2Dialog *d = new CPortal2Dialog(this, name);
	d->Load(tall);
	m_dialogs.AddToTail(d);
}

void CPortal2Menu::CloseDialog()
{
	if (!m_dialogs.Count())
		return;
	m_dialogs.Tail()->MarkForDeletion();
	m_dialogs.RemoveMultipleFromTail(1);
	m_trapRow = -1;
	if (m_dialogs.Count())
		m_dialogs.Tail()->SetVisible(true);
	else
		ShowRoot(true);
}

void CPortal2Menu::CloseAllDialogs()
{
	while (m_dialogs.Count())
		CloseDialog();
}

void CPortal2Menu::OnTick()
{
	CBasePanel *base = dynamic_cast<CBasePanel *>(GetParent());
	const bool inLevel = GameUI().IsInLevel();
	if (base && base->IsLevelLoading())
		m_uploadCheckAt = 0.0;
	if (!m_built || inLevel != m_inLevel)
		Build(inLevel);
	if (m_autosaveAt != 0.0 && Plat_FloatTime() >= m_autosaveAt)
	{
		m_autosaveAt = 0.0;
		if (inLevel)
			engine->ClientCmd_Unrestricted("autosave\n");
	}
	if (base)
		base->HideForkMenu();
	// Portal 2 shows only the loading screen during a load.
	if (base)
		SetVisible(!base->IsLevelLoading());
}

// The engine sends Escape here while the UI is up: it backs out of a dialog, with the same flip as the back button
CON_COMMAND(portal2_menu_escape, "Backs out of the open menu dialog, or hides the menu in a level")
{
	if (s_portal2Menu)
		s_portal2Menu->OnEscape();
}

void CPortal2Menu::OnEscape()
{
	if (m_trapRow >= 0)
		return;
	if (m_dialogs.Count())
		OnCommand("back");
	else if (m_inLevel)
		engine->ClientCmd_Unrestricted("gameui_hide\n");
}

void CPortal2Menu::RunMenuChange(const char *command)
{
	if (!Q_stricmp(command, "back"))
		CloseDialog();
	else
		OpenDialog(command + 4);
}

void CPortal2Menu::OnThink()
{
	BaseClass::OnThink();
	// A save file the player just uploaded, already in the save folder
	if (EM_ASM_INT({ return Module.p2saves && Module.p2saves.takeUpload() ? 1 : 0; }))
	{
		CloseAllDialogs();
		engine->ClientCmd_Unrestricted("load portal2_upload\n");
		m_uploadCheckAt = Plat_FloatTime() + 3.0;
	}
	// The engine only prints it when a save won't load. A load hides this menu and clears the check, in OnTick.
	if (m_uploadCheckAt != 0.0 && Plat_FloatTime() >= m_uploadCheckAt)
	{
		m_uploadCheckAt = 0.0;
		Portal2Menu_ShowMessage("That save file could not be loaded.");
	}
	// The screen flips from the frame before a change to the frame after it, so the change waits one frame, then the new frame gets one to draw
	if (m_transitionState == 1)
	{
		m_transitionState = 2;
		RunMenuChange(m_transitionCommand);
		EM_ASM({ if (Module.p2transition) Module.p2transition.hold(); });
	}
	else if (m_transitionState == 2)
	{
		m_transitionState = 0;
		EM_ASM({ if (Module.p2transition) Module.p2transition.start(); });
	}
	if (m_trapRow < 0 || !m_dialogs.Count())
		return;
	ButtonCode_t code = BUTTON_CODE_INVALID;
	if (!engine->CheckDoneKeyTrapping(code))
		return;
	CPortal2Dialog *d = m_dialogs.Tail();
	if (code != KEY_ESCAPE && code != BUTTON_CODE_INVALID && d->BindingOf(m_trapRow))
	{
		char cmd[256];
		Q_snprintf(cmd, sizeof(cmd), "bind \"%s\" \"%s\"\n", g_pInputSystem->ButtonCodeToString(code), d->BindingOf(m_trapRow));
		engine->ClientCmd_Unrestricted(cmd);
	}
	m_trapRow = -1;
	d->RefreshBindings();
}

void CPortal2Menu::OnCommand(const char *command)
{
	if (!Q_stricmp(command, "nothing"))
		return;
	if (!Q_stricmp(command, "openwasmrip"))
	{
		EM_ASM({ window.open("https://wasm.rip", "_blank", "noopener"); });
		return;
	}
	if (!Q_stricmp(command, "back") || !Q_strncmp(command, "dlg:", 4))
	{
		if (!ui_transition_effect.GetBool() || m_transitionState != 0)
		{
			RunMenuChange(command);
			return;
		}
		int wide, tall;
		surface()->GetScreenSize(wide, tall);
		IScheme *scheme = vgui::scheme()->GetIScheme(GetScheme());
		const int tileW = Scale(atoi(scheme->GetResourceString("Dialog.TileWidth"))), tileT = Scale(atoi(scheme->GetResourceString("Dialog.TileHeight")));
		const int pinX = Scale(atoi(scheme->GetResourceString("Dialog.PinFromLeft")));
		// Lines the grid up with the bottom of a dialog's tiles, which end above the back button
		const int pinY = tall - Scale(atoi(scheme->GetResourceString("Dialog.PinFromBottom"))) - Scale(27);
		Q_strncpy(m_transitionCommand, command, sizeof(m_transitionCommand));
		m_transitionState = 3;
		EM_ASM({ if (Module.p2transition) Module.p2transition.begin($0, $1, $2, $3, $4, $5, $6); },
			Q_stricmp(command, "back") ? 1 : -1, tileW, tileT, pinX, pinY, ui_transition_time.GetFloat(), ui_transition_time.GetFloat() * ui_transition_delay.GetFloat());
		return;
	}
	else if (!Q_strncmp(command, "cycle:", 6))
	{
		for (int i = 0; i < ARRAYSIZE(s_listOptions); i++)
		{
			const ListOption_t &o = s_listOptions[i];
			if (Q_stricmp(command + 6, o.button))
				continue;
			ConVar *v = cvar->FindVar(o.cvar), *sub = cvar->FindVar("cc_subtitles");
			if (v && sub && !Q_stricmp(o.cvar, "closecaption"))
			{
				// Off, subtitles (speech only), full captions; the right arrow goes forward and the left back.
				const int state = !v->GetBool() ? 0 : sub->GetBool() ? 1 : 2;
				const int next = (state + (m_dialogs.Count() && m_dialogs.Tail()->CycleBack(command + 6) ? 2 : 1)) % 3;
				v->SetValue(next != 0);
				sub->SetValue(next == 1);
			}
			else if (v)
				v->SetValue(!Q_stricmp(v->GetString(), o.values[1]) ? o.values[0] : o.values[1]);
		}
		if (m_dialogs.Count())
			m_dialogs.Tail()->RefreshLists();
	}
	else if (!Q_strncmp(command, "chapter:", 8))
	{
		const int n = atoi(command + 8);
		if (n < 1 || n > ARRAYSIZE(k_ChapterMaps) || !m_dialogs.Count())
			return;
		// First click shows the chapter's picture, a second on the same one starts it. Chapter 1 opens selected.
		static int s_selected = 1;
		if (s_selected != n)
		{
			s_selected = n;
			m_dialogs.Tail()->SelectChapter(n);
			return;
		}
		s_selected = 1;
		char cmd[64];
		Q_snprintf(cmd, sizeof(cmd), "map %s\n", k_ChapterMaps[n - 1]);
		Portal2Loading_SetMap(k_ChapterMaps[n - 1]);
		CloseAllDialogs();
		engine->ClientCmd_Unrestricted(cmd);
	}
	else if (!Q_strncmp(command, "bind:", 5))
	{
		m_trapRow = atoi(command + 5);
		if (CPortal2MenuButton *row = m_dialogs.Count() ? m_dialogs.Tail()->Row(m_trapRow) : NULL)
			row->SetValue(L"...");
		engine->StartKeyTrapMode();
	}
	else if (!Q_strncmp(command, "load:", 5))
	{
		char cmd[MAX_PATH + 16];
		Q_snprintf(cmd, sizeof(cmd), "load \"%s\"\n", command + 5);
		CloseAllDialogs();
		engine->ClientCmd_Unrestricted(cmd);
	}
	else if (!Q_strncmp(command, "save:", 5))
	{
		char cmd[MAX_PATH + 16];
		if (command[5])
			Q_snprintf(cmd, sizeof(cmd), "save \"%s\"\n", command + 5);
		else
			Q_snprintf(cmd, sizeof(cmd), "save \"save%d\"\n", (int)Plat_MSTime());
		CloseAllDialogs();
		engine->ClientCmd_Unrestricted(cmd);
	}
	else if (!Q_strncmp(command, "confirmed:", 10))
	{
		char action[32];
		Q_strncpy(action, command + 10, sizeof(action));
		CloseAllDialogs();
		OnCommand(action);
	}
	else if (!Q_stricmp(command, "websave"))
	{
		// The page downloads the file once the engine has written it
		EM_ASM({ if (Module.p2saves) Module.p2saves.expectDownload(); });
		CloseAllDialogs();
		engine->ClientCmd_Unrestricted("save portal2_save\n");
	}
	else if (!Q_stricmp(command, "webload"))
	{
		EM_ASM({ if (Module.p2saves) Module.p2saves.pickUpload(); });
	}
	else if (!Q_stricmp(command, "latest"))
	{
		// The newest save by file time, as Portal 2's Continue and Load Last Save do.
		FileFindHandle_t h;
		char best[MAX_PATH] = "";
		long bestTime = 0;
		for (const char *f = g_pFullFileSystem->FindFirstEx("save/*.sav", "MOD", &h); f; f = g_pFullFileSystem->FindNext(h))
		{
			char path[MAX_PATH];
			Q_snprintf(path, sizeof(path), "save/%s", f);
			const long t = g_pFullFileSystem->GetFileTime(path, "MOD");
			if (t >= bestTime)
			{
				bestTime = t;
				V_FileBase(f, best, sizeof(best));
			}
		}
		g_pFullFileSystem->FindClose(h);
		if (best[0])
		{
			char cmd[MAX_PATH + 16];
			Q_snprintf(cmd, sizeof(cmd), "load \"%s\"\n", best);
			engine->ClientCmd_Unrestricted(cmd);
		}
	}
	else
		GetParent()->OnCommand(command);
}

void CPortal2Menu::Paint()
{
	// Commands run before this frame's Think, so the old screen is only complete once this frame has painted
	if (m_transitionState == 3)
		m_transitionState = 1;
	if (m_inLevel)
	{
		// Dim the game behind the dialog, as Portal 2 does.
		int wide, tall;
		GetSize(wide, tall);
		surface()->DrawSetColor(0, 0, 0, 120);
		surface()->DrawFilledRect(0, 0, wide, tall);
		if (!m_dialogs.Count())
		{
			IScheme *scheme = vgui::scheme()->GetIScheme(GetScheme());
			const int tileW = Scale(atoi(scheme->GetResourceString("Dialog.TileWidth"))), tileT = Scale(atoi(scheme->GetResourceString("Dialog.TileHeight")));
			const int cols = tileW ? m_dialogW / tileW : 1;
			DrawDialogTiles(m_dialogX, m_dialogY, cols, tileT ? m_dialogT / tileT : 1, cols, tileW, tileT);
		}
	}
	if (m_logo == -1)
	{
		m_logo = surface()->CreateNewTextureID();
		surface()->DrawSetTextureFile(m_logo, "vgui/portal2logo", false, false);
	}
	if (!m_buttons.Count() || m_dialogs.Count())
		return;
	// Placed by the scheme's own Logo values.
	IScheme *logoScheme = vgui::scheme()->GetIScheme(GetScheme());
	const int logoX = Scale(atoi(logoScheme->GetResourceString("Logo.X"))), logoY = Scale(atoi(logoScheme->GetResourceString("Logo.Y")));
	const int logoW = Scale(atoi(logoScheme->GetResourceString("Logo.Width"))), logoT = Scale(atoi(logoScheme->GetResourceString("Logo.Height")));
	surface()->DrawSetColor(255, 255, 255, 255);
	surface()->DrawSetTexture(m_logo);
	surface()->DrawTexturedRect(logoX, logoY, logoX + logoW, logoY + logoT);
}
#endif

void Portal2Menu_ShowMessage(const char *text)
{
	const wchar_t *found = text && text[0] == '#' ? g_pVGuiLocalize->Find(text) : NULL;
	if (found)
		V_wcsncpy(s_messageText, found, sizeof(s_messageText));
	else
		g_pVGuiLocalize->ConvertANSIToUnicode(text ? text : "", s_messageText, sizeof(s_messageText));
	if (s_portal2Menu)
		s_portal2Menu->OnCommand("dlg:message");
}
