//========= Port code, not Valve's ============//
// See Portal2Menu.cpp.
//=============================================//
#ifndef PORTAL2MENU_H
#define PORTAL2MENU_H
#ifdef __EMSCRIPTEN__

#include "vgui_controls/Panel.h"
#include "tier1/utlvector.h"

class CPortal2MenuButton;
class CPortal2Dialog;

class CPortal2Menu : public vgui::Panel
{
	DECLARE_CLASS_SIMPLE(CPortal2Menu, vgui::Panel);
public:
	explicit CPortal2Menu(vgui::Panel *parent);
	void OnCommand(const char *command);
	void Paint();
	void OnThink();
	void OnEscape();
	MESSAGE_FUNC(OnTick, "Tick");

private:
	void Build(bool inLevel);
	void OpenDialog(const char *name);
	void CloseDialog();
	void CloseAllDialogs();
	void RunMenuChange(const char *command);
	void ShowRoot(bool show);

	CUtlVector<CPortal2MenuButton *> m_buttons;
	CUtlVector<CPortal2Dialog *> m_dialogs;
	bool m_inLevel, m_built;
	int m_logo;
	int m_dialogX, m_dialogY, m_dialogW, m_dialogT;
	int m_trapRow;
	char m_transitionCommand[64];
	int m_transitionState;
	double m_autosaveAt;
	double m_uploadCheckAt;
};

#endif
#endif

// Portal 2's loading screen, in place of the fork's dialog
void Portal2Loading_Start(vgui::Panel *parent);
bool Portal2Loading_SetProgress(float fraction);
void Portal2Loading_Stop();
void Portal2Loading_SetMap(const char *mapName);
void Portal2Menu_ShowMessage(const char *text);
// Portal 2's layout files are in the install: the stand-in menu runs. Otherwise (Portal) the fork's own menu shows.
bool Portal2Menu_Wanted();
