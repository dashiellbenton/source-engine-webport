//========= Copyright Valve Corporation, All rights reserved. ============//
//
// Purpose: 
//
// $NoKeywords: $
//=============================================================================//

#ifndef VCOLLIDE_H
#define VCOLLIDE_H
#ifdef _WIN32
#pragma once
#endif

class CPhysCollide;

struct vcollide_t
{
	unsigned short solidCount : 15;
	unsigned short isPacked : 1;
	unsigned short descSize;
	// VPhysicsSolids
	CPhysCollide	**solids;
	char			*pKeyValues;
	// Portal 2's layout: the lifted games keep per-model data here (ragdoll constraints, through IPhysicsCollision::VCollideAllocUserData,
	// which the page answers) and read it at +0xc. Without it they read the next field of the owner (mdlcache's m_HardwareData).
	void			*pUserData;
};

#endif // VCOLLIDE_H
