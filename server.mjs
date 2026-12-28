import {createServer} from 'node:http';
import {createHandler} from './app/backend.mjs';
const port=Number(process.env.PORT||43101);
createServer(createHandler({origin:'http://127.0.0.1:'+port})).listen(port,'127.0.0.1',()=>console.log('Local app: http://127.0.0.1:'+port));
