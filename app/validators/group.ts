import vine from '@vinejs/vine'

export const googleSignInValidator = vine.create({
  idToken: vine.string().trim().minLength(20).maxLength(8192),
})

export const groupNameValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(60),
})

export const joinGroupValidator = vine.create({
  // Accepts the bare code or a full `/join/<code>` link.
  code: vine.string().trim().minLength(4).maxLength(512),
})

export const moveRoomValidator = vine.create({
  groupId: vine.number().withoutDecimals().positive(),
})
