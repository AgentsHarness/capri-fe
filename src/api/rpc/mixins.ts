import { sessionsRpc } from './sessions'
import { runtimesRpc } from './runtimes'
import { gitRpc } from './git'
import { toolsRpc } from './tools'
import { promptRpc } from './prompt'
import { hostsRpc } from './hosts'
import { tasksRpc } from './tasks'
import { queueRpc } from './queue'
import { searchRpc } from './search'
import { goalRpc } from './goal'
import { modesRpc } from './modes'
import { assistRpc } from './assist'
import { memoryRpc } from './memory'
import { usageRpc } from './usage'
import { agentsRpc } from './agents'
import { guestTokensRpc } from './guestTokens'
import { usersRpc } from './users'

export const rpcMixins = {
  ...sessionsRpc,
  ...runtimesRpc,
  ...gitRpc,
  ...toolsRpc,
  ...promptRpc,
  ...hostsRpc,
  ...tasksRpc,
  ...queueRpc,
  ...searchRpc,
  ...goalRpc,
  ...modesRpc,
  ...assistRpc,
  ...memoryRpc,
  ...usageRpc,
  ...agentsRpc,
  ...guestTokensRpc,
  ...usersRpc,
}

export type RpcApi = {
  [K in keyof typeof rpcMixins]: OmitThisParameter<(typeof rpcMixins)[K]>
}
