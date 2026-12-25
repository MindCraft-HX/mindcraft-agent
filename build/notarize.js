exports.default = async function notarizing (context) {
  const {electronPlatformName, appOutDir} = context
  if (electronPlatformName !== 'darwin') {
    return
  }

  // 公证凭据只从环境变量读取，不得写回本文件：
  //   APPLE_ID                     Apple 开发者帐号（Apple ID）
  //   APPLE_APP_SPECIFIC_PASSWORD  App 专用密码（兼容旧变量名 APPLE_ID_PASSWORD）
  //   APPLE_TEAM_ID                开发者团队 ID
  const appleId = process.env.APPLE_ID
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD || process.env.APPLE_ID_PASSWORD
  const teamId = process.env.APPLE_TEAM_ID

  // 任一凭据缺失：打印提示并跳过公证，不阻断无证书的本地开源构建
  const missing = [
    !appleId && 'APPLE_ID',
    !appleIdPassword && 'APPLE_APP_SPECIFIC_PASSWORD',
    !teamId && 'APPLE_TEAM_ID'
  ].filter(Boolean)
  if (missing.length > 0) {
    console.warn(`[notarize] 跳过公证：缺少环境变量 ${missing.join(', ')}；本地无证书构建可忽略，正式发布前请在构建环境中注入`)
    return undefined
  }

  const { notarize } = await import('@electron/notarize');
  // 获取xxx.app 路径
  const appName = context.packager.appInfo.productFilename
  let appPath = `${appOutDir}/${appName}.app`
  console.log("appPath ",appPath)

  // 指定公证工具为notarytool
  return  await notarize({ tool: 'notarytool',
    appPath,
    appleId,
    appleIdPassword,
    teamId
  });
}
